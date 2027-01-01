// How strongly the ranges select a color, as `luminance_range.rs` and `color_range.rs` work it out.

override BRIGHTNESS_ROOT: f32;
override FULL_PART: f32;
override LIGHTNESS_WEIGHT: f32;

// More than any two colors differ.
const ENDLESSLY_DIFFERENT = 1e30;

@group(0) @binding(10) var<uniform> extent: ColorExtent;

fn luminance_range_strength(range: LuminanceRange, light: vec3f) -> f32 {
  let brightness = min(pow(max(luminance(light), 0.0), 1.0 / BRIGHTNESS_ROOT), 1.0);
  return smoothstep(range.fade_in_start, range.min, brightness)
    * (1.0 - smoothstep(range.max, range.fade_out_end, brightness));
}

// A sampled color, from its place between the least, 0, and the most, 1, of each part.
fn sampled_color(range: ColorRange, number: u32) -> vec3f {
  let first = range.first_sample + number * 3u;
  let place = vec3f(tables[first], tables[first + 1u], tables[first + 2u]);
  return mix(extent.least, extent.most, place);
}

fn color_range_strength(range: ColorRange, light: vec3f) -> f32 {
  let color = to_lab(light);
  var nearest = ENDLESSLY_DIFFERENT;
  for (var number = 0u; number < range.sample_count; number++) {
    let difference = color - sampled_color(range, number);
    let weighted = difference * vec3f(LIGHTNESS_WEIGHT, 1.0, 1.0);
    nearest = min(nearest, length(weighted));
  }
  return 1.0 - smoothstep(range.reach * FULL_PART, range.reach, nearest);
}
