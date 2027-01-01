// Finds the areas that highlights and shadows go by: the guided filter of `guided_filter.rs`, which
// explains it. Its two programs work on a small grid of cells, each followed by `average_windows.wgsl`.

override DETAIL_STOPS: f32;

// Two numbers for each cell. First they are the mean of its brightness and the square of that, and in
// the end the slope and the offset of its line.
@group(0) @binding(3) var<storage, read_write> cells: array<vec2f>;

fn is_past_last_cell(cell: u32) -> bool {
  return cell >= settings.areas.columns * settings.areas.rows;
}

// Averages how bright the pixels of each cell are.
@compute @workgroup_size(GROUP_SIZE)
fn measure_cells(
  @builtin(global_invocation_id) id: vec3u,
  @builtin(num_workgroups) groups: vec3u,
) {
  let cell = item_number(id, groups);
  if is_past_last_cell(cell) {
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
      let color = photo_color(y * settings.photo.width + x);
      sum += brightness_in_stops(balanced_scene_light(color));
    }
  }
  let mean = sum / f32((right - left) * (bottom - top));
  cells[cell] = vec2f(mean, mean * mean);
}

// Fits a line to the window around each cell.
@compute @workgroup_size(GROUP_SIZE)
fn fit_lines(
  @builtin(global_invocation_id) id: vec3u,
  @builtin(num_workgroups) groups: vec3u,
) {
  let cell = item_number(id, groups);
  if is_past_last_cell(cell) {
    return;
  }
  let mean = cells[cell].x;
  let mean_square = cells[cell].y;
  let variance = max(mean_square - mean * mean, 0.0);
  let slope = variance / (variance + DETAIL_STOPS * DETAIL_STOPS);
  cells[cell] = vec2f(slope, mean * (1.0 - slope));
}
