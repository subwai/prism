// Starts finding a photo's areas: the guided filter of `guided_filter.rs`, which explains it. It works
// on a small grid of cells. `average_windows.wgsl` and `fit_lines.wgsl` do the rest.
//
// `scene_light_at`, which gives the photo's pixels, is in another file, as masks measure the photo the
// other edits have changed already.

// The mean of each cell's brightness, and the square of that.
@group(0) @binding(3) var<storage, read_write> cells: array<vec2f>;

@compute @workgroup_size(GROUP_SIZE)
fn measure_cells(
  @builtin(global_invocation_id) id: vec3u,
  @builtin(num_workgroups) groups: vec3u,
) {
  let cell = item_number(id, groups);
  if cell >= settings.areas.columns * settings.areas.rows {
    return;
  }
  let edge = settings.areas.cell_edge;
  let left = cell % settings.areas.columns * edge;
  let top = cell / settings.areas.columns * edge;
  let right = min(left + edge, settings.photo.width);
  let bottom = min(top + edge, settings.photo.height);
  var sum = 0.0;
  for (var y = top; y < bottom; y++) {
    for (var x = left; x < right; x++) {
      sum += brightness_in_stops(scene_light_at(y * settings.photo.width + x));
    }
  }
  let mean = sum / f32((right - left) * (bottom - top));
  cells[cell] = vec2f(mean, mean * mean);
}
