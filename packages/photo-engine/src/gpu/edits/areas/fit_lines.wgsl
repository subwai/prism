// Fits a line to the window around each cell of the grid that a photo's areas are found on, as
// `guided_filter.rs` does.

// Differences in brightness well below this many stops are smoothed away.
override DETAIL_STOPS: f32;

// For the window around each cell, the mean of its brightness and the mean of its squares.
@group(0) @binding(3) var<storage, read> means: array<vec2f>;
// The slope and the offset of each cell's line.
@group(0) @binding(4) var<storage, read_write> lines: array<vec2f>;

@compute @workgroup_size(GROUP_SIZE)
fn fit_lines(
  @builtin(global_invocation_id) id: vec3u,
  @builtin(num_workgroups) groups: vec3u,
) {
  let cell = item_number(id, groups);
  if cell >= settings.areas.columns * settings.areas.rows {
    return;
  }
  let mean = means[cell].x;
  let mean_square = means[cell].y;
  let variance = max(mean_square - mean * mean, 0.0);
  let slope = variance / (variance + DETAIL_STOPS * DETAIL_STOPS);
  lines[cell] = vec2f(slope, mean * (1.0 - slope));
}
