// Ends a render: adds the vignette and color grading to the cropped and shrunk photo, and stores it in
// Display P3 with 8 bits a channel. As `vignette.rs`, `color_grading.rs` and `display_p3.rs` do.
//
// `color_to_finish`, which gives the photo's pixels, is in a file of its own, as there are three ways.

override DARKENING_STOPS: f32;
override BRIGHTENING_POWER: f32;
override SPARED_HIGHLIGHTS_START: f32;
override SPARED_HIGHLIGHTS_END: f32;
// The curve that Display P3 stores light with, from `srgb_curve.rs`.
override STRAIGHT_LIGHT: f32;
override STRAIGHT_SLOPE: f32;
override CURVE_SCALE: f32;
override CURVE_OFFSET: f32;
override CURVE_POWER: f32;
// How many steps of light the processor tells apart when it stores a color.
override LIGHT_STEPS: f32;

// Three bytes a pixel leave no gaps if four pixels are written at once, as three numbers.
const PIXELS_AT_ONCE = 4u;

@group(0) @binding(5) var<storage, read_write> stored: array<u32>;

// How far out a pixel is, from 0 at the photo's center to 1 at its corners.
fn distance_out(pixel: vec2u) -> f32 {
  let vignette = settings.vignette;
  let from_center = abs(vec2f(pixel) + 0.5 - vec2f(vignette.center_x, vignette.center_y));
  let out = from_center / vec2f(vignette.radius_x, vignette.radius_y);
  if vignette.power == 2.0 {
    return length(out) / vignette.corner;
  }
  let powers = pow(out, vec2f(vignette.power));
  return pow(powers.x + powers.y, 1.0 / vignette.power) / vignette.corner;
}

fn apply_vignette(pixel: vec2u, color: vec3f) -> vec3f {
  let vignette = settings.vignette;
  let strength = abs(vignette.amount)
    * smoothstep(vignette.start, vignette.end, distance_out(pixel));
  if strength == 0.0 {
    return color;
  }
  if vignette.amount > 0.0 {
    return color + (1.0 - color) * pow(strength, BRIGHTENING_POWER);
  }
  let strongest = max(max(color.r, color.g), color.b);
  let spared = vignette.highlights
    * smoothstep(SPARED_HIGHLIGHTS_START, SPARED_HIGHLIGHTS_END, strongest);
  let gain = exp2(-DARKENING_STOPS * strength * (1.0 - spared));
  let scene_light = apply_keeping_hue(settings.restore_curve, color);
  return apply_keeping_hue(settings.finish_curve, scene_light * gain);
}

fn grade_colors(light: vec3f) -> vec3f {
  let grading = settings.color_grading;
  let color = to_oklab(light);
  let lightness = clamp(color.lightness, 0.0, 1.0);
  let in_shadows = 1.0
    - smoothstep(grading.shadows_end - grading.fade, grading.shadows_end + grading.fade, lightness);
  let in_highlights = smoothstep(
    grading.highlights_start - grading.fade,
    grading.highlights_start + grading.fade,
    lightness,
  );
  let in_midtones = 1.0 - in_shadows - in_highlights;
  let tint = in_shadows * vec2f(grading.shadows.tint_a, grading.shadows.tint_b)
    + in_midtones * vec2f(grading.midtones.tint_a, grading.midtones.tint_b)
    + in_highlights * vec2f(grading.highlights.tint_a, grading.highlights.tint_b);
  let brightness = in_shadows * grading.shadows.brightness
    + in_midtones * grading.midtones.brightness
    + in_highlights * grading.highlights.brightness;
  let tint_strength = 4.0 * lightness * (1.0 - lightness);
  let tinted = Oklab(color.lightness, color.ab + tint * tint_strength);
  return to_light(change_brightness(tinted, brightness));
}

// The numbers from 0 to 255 that stand for a color's light in Display P3. The light is rounded to the
// processor's steps first, as else one channel in 30 comes out one number off.
fn stored_values(display_light: vec3f) -> vec3u {
  let steps = floor(clamp(display_light, vec3f(0.0), vec3f(1.0)) * LIGHT_STEPS + 0.5);
  let light = steps / LIGHT_STEPS;
  let curved = CURVE_SCALE * pow(light, vec3f(1.0 / CURVE_POWER)) - CURVE_OFFSET;
  let stored = select(curved, light * STRAIGHT_SLOPE, light <= vec3f(STRAIGHT_LIGHT));
  return vec3u(stored * 255.0 + 0.5);
}

// The red, green and blue to store for a pixel of the finished photo. 0 past its end.
fn finished_pixel(number: u32) -> vec3u {
  let size = vec2u(settings.finished.width, settings.finished.height);
  if number >= size.x * size.y {
    return vec3u(0u);
  }
  let pixel = vec2u(number % size.x, number / size.x);
  var color = color_to_finish(pixel);
  if settings.vignette.is_used != 0u {
    color = apply_vignette(pixel, color);
  }
  if settings.color_grading.is_used != 0u {
    color = grade_colors(color);
  }
  return stored_values(transform_color(settings.working_space_to_display_p3, color));
}

@compute @workgroup_size(GROUP_SIZE)
fn finish_photo(
  @builtin(global_invocation_id) id: vec3u,
  @builtin(num_workgroups) groups: vec3u,
) {
  let quad = item_number(id, groups);
  let first = quad * PIXELS_AT_ONCE;
  if first >= settings.finished.width * settings.finished.height {
    return;
  }
  let one = finished_pixel(first);
  let two = finished_pixel(first + 1u);
  let three = finished_pixel(first + 2u);
  let four = finished_pixel(first + 3u);
  stored[quad * 3u] = one.r | (one.g << 8u) | (one.b << 16u) | (two.r << 24u);
  stored[quad * 3u + 1u] = two.g | (two.b << 8u) | (three.r << 16u) | (three.g << 24u);
  stored[quad * 3u + 2u] = three.b | (four.r << 8u) | (four.g << 16u) | (four.b << 24u);
}
