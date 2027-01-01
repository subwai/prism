// The photo with the edits for all of it, and then with each mask group that has been applied. The groups
// change it in place.

@group(0) @binding(2) var<storage, read_write> adjusted: array<vec4f>;

// The scene's light at a pixel, for `measure_cells.wgsl` to find areas in.
fn scene_light_at(pixel: u32) -> vec3f {
  return apply_keeping_hue(settings.restore_curve, adjusted[pixel].rgb);
}
