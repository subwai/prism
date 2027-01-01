// Applies the edits for the whole photo: white balance, tone, the tone curves and colors.
// Each does what the Rust module of its name does for the processor.

override HUE_STEPS: u32;
override CLEAR_HUE_CHROMA: f32;
override VIBRANCE_STRENGTHENING: f32;
override VIBRANCE_WEAKENING: f32;
override SKIN_REACH: f32;
override SKIN_PROTECTION: f32;

// How many numbers the mixer's table has for each hue: a sine, a cosine, a strength and a brightness.
const NUMBERS_PER_HUE_CHANGE = 4u;

// The slope and the offset of the line of each cell, from `fit_lines.wgsl`.
@group(0) @binding(3) var<storage, read> lines: array<vec2f>;
@group(0) @binding(4) var<storage, read_write> adjusted: array<vec4f>;

// How bright the area around a pixel is, in stops.
fn area_stops(pixel: vec2u, pixel_stops: f32) -> f32 {
  let cells = nearest_cells(pixel);
  let nearest = NearestLines(
    lines[cells.top_left],
    lines[cells.bottom_left],
    lines[cells.top_right],
    lines[cells.bottom_right],
  );
  return smooth_stops(cells, nearest, pixel_stops);
}

fn change_tone(pixel: vec2u, scene_light: vec3f) -> vec3f {
  let tone = settings.tone;
  var color = scene_light;
  if tone.uses_areas != 0u {
    let area = area_stops(pixel, brightness_in_stops(color));
    color = change_highlights_and_shadows(tone, color, area);
  }
  return finish_tone(tone, color);
}

fn apply_curves(photo_color: vec3f) -> vec3f {
  var color = photo_color;
  if settings.curves.all_channels.is_used != 0u {
    color = apply_keeping_hue(settings.curves.all_channels, color);
  }
  if settings.curves.red.is_used != 0u {
    color.r = curve_output(settings.curves.red, color.r);
  }
  if settings.curves.green.is_used != 0u {
    color.g = curve_output(settings.curves.green, color.g);
  }
  if settings.curves.blue.is_used != 0u {
    color.b = curve_output(settings.curves.blue, color.b);
  }
  return color;
}

// Where a hue is in the tables over all hues, as `hue_bands.rs` lays them out.
fn hue_step(ab: vec2f) -> u32 {
  let size = abs(ab.x) + abs(ab.y);
  if size == 0.0 {
    return 0u;
  }
  let from_right_corner = 1.0 - ab.x / size;
  let place = select(4.0 - from_right_corner, from_right_corner, ab.y >= 0.0);
  return u32(place / 4.0 * f32(HUE_STEPS) + 0.5) % HUE_STEPS;
}

fn hue_clarity(color: Oklab) -> f32 {
  return smoothstep(0.0, CLEAR_HUE_CHROMA, length(color.ab));
}

fn mix_colors(color: Oklab) -> Oklab {
  let first = settings.color.first_hue_change + hue_step(color.ab) * NUMBERS_PER_HUE_CHANGE;
  let sin = tables[first];
  let cos = tables[first + 1u];
  let strength = tables[first + 2u];
  let brightness = tables[first + 3u] * hue_clarity(color);
  let turned = vec2f(
    color.ab.x * cos - color.ab.y * sin,
    color.ab.x * sin + color.ab.y * cos,
  );
  return change_brightness(change_strength(Oklab(color.lightness, turned), strength), brightness);
}

fn apply_vibrance(color: Oklab) -> Oklab {
  let vibrance = settings.color.vibrance;
  let chroma = length(color.ab);
  if vibrance == 0.0 || chroma == 0.0 {
    return color;
  }
  let paleness = 1.0 - min(chroma / STRONGEST_CHROMA, 1.0);
  let skin = vec2f(settings.color.skin_a, settings.color.skin_b);
  let protection = SKIN_PROTECTION * smoothstep(SKIN_REACH, 1.0, dot(color.ab, skin) / chroma);
  let most = select(VIBRANCE_WEAKENING, VIBRANCE_STRENGTHENING, vibrance > 0.0);
  return change_strength(color, vibrance * most * paleness * (1.0 - protection));
}

fn turn_grey(color: Oklab, light: vec3f) -> Oklab {
  let grey = Oklab(cube_root(vec3f(luminance(light))).x, vec2f(0.0));
  let brightness = tables[settings.color.first_grey_brightness + hue_step(color.ab)];
  return change_brightness(grey, brightness * hue_clarity(color));
}

fn change_colors(light: vec3f) -> vec3f {
  var color = to_oklab(light);
  if settings.color.turns_grey != 0u {
    return to_light(turn_grey(color, light));
  }
  if settings.color.uses_mixer != 0u {
    color = mix_colors(color);
  }
  return to_light(change_strength(apply_vibrance(color), settings.color.saturation));
}

// The photo's color at a pixel, with all of these edits.
fn adjusted_color(pixel: vec2u) -> vec3f {
  let number = pixel.y * settings.photo.width + pixel.x;
  var color = scene_light_at(number);
  if settings.tone.curve.is_used != 0u {
    color = change_tone(pixel, color);
  }
  color = apply_curves(color);
  if settings.color.changes_color != 0u {
    color = change_colors(color);
  }
  return color;
}

@compute @workgroup_size(GROUP_SIZE)
fn adjust_whole_photo(
  @builtin(global_invocation_id) id: vec3u,
  @builtin(num_workgroups) groups: vec3u,
) {
  let number = item_number(id, groups);
  if number >= settings.photo.width * settings.photo.height {
    return;
  }
  let pixel = vec2u(number % settings.photo.width, number / settings.photo.width);
  adjusted[number] = vec4f(adjusted_color(pixel), 0.0);
}
