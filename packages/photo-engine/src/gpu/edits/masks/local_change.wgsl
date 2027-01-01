// What the sliders of a mask group do to a pixel, as `local_change.rs` and `clarity.rs` work it out.

override CLARITY_STRENGTH: f32;
override DARK_END_START: f32;
override DARK_END_END: f32;
override BRIGHT_END_START: f32;
override BRIGHT_END_END: f32;

// The slope and the offset of the line of each cell, for the areas clarity goes by.
@group(0) @binding(3) var<storage, read> clarity_lines: array<vec2f>;
// The same for highlights and shadows, which tell detail from edges differently.
@group(0) @binding(4) var<storage, read> tone_lines: array<vec2f>;

fn apply_clarity(cells: NearestCells, color: vec3f) -> vec3f {
  let nearest = NearestLines(
    clarity_lines[cells.top_left],
    clarity_lines[cells.bottom_left],
    clarity_lines[cells.top_right],
    clarity_lines[cells.bottom_right],
  );
  let stops = brightness_in_stops(color);
  let area = smooth_stops(cells, nearest, stops);
  let in_middle_tones = smoothstep(DARK_END_START, DARK_END_END, area)
    * (1.0 - smoothstep(BRIGHT_END_START, BRIGHT_END_END, area));
  return color
    * exp2(mask_group.clarity * CLARITY_STRENGTH * in_middle_tones * (stops - area));
}

fn apply_highlights_and_shadows(cells: NearestCells, color: vec3f) -> vec3f {
  let nearest = NearestLines(
    tone_lines[cells.top_left],
    tone_lines[cells.bottom_left],
    tone_lines[cells.top_right],
    tone_lines[cells.bottom_right],
  );
  let area = smooth_stops(cells, nearest, brightness_in_stops(color));
  return change_highlights_and_shadows(mask_group.tone, color, area);
}

fn change_scene_light(pixel: vec2u, light: vec3f) -> vec3f {
  let cells = nearest_cells(pixel);
  var color = apply_keeping_hue(settings.restore_curve, light);
  if mask_group.clarity != 0.0 {
    color = apply_clarity(cells, color);
  }
  if mask_group.white_balance.is_used != 0u {
    color = change_white_balance(mask_group.white_balance, color);
  }
  if mask_group.tone.uses_areas != 0u {
    color = apply_highlights_and_shadows(cells, color);
  }
  return finish_tone(mask_group.tone, color);
}

fn change_locally(pixel: vec2u, light: vec3f) -> vec3f {
  var color = light;
  if mask_group.changes_scene_light != 0u {
    color = change_scene_light(pixel, color);
  }
  if mask_group.saturation != 0.0 {
    color = to_light(change_strength(to_oklab(color), mask_group.saturation));
  }
  return color;
}
