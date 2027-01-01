// Measures the extent of the photo's colors before the first mask group changes them, as `color_range.rs`
// does. Its first program measures each row, and the second joins what all rows found.

@group(0) @binding(3) var<storage, read_write> row_extents: array<ColorExtent>;
@group(0) @binding(4) var<storage, read_write> extent: ColorExtent;

// Only every few rows are measured.
fn measured_rows() -> u32 {
  return (settings.photo.height + settings.color_step - 1u) / settings.color_step;
}

@compute @workgroup_size(GROUP_SIZE)
fn measure_colors_of_rows(
  @builtin(global_invocation_id) id: vec3u,
  @builtin(num_workgroups) groups: vec3u,
) {
  let row = item_number(id, groups);
  if row >= measured_rows() {
    return;
  }
  let first = row * settings.color_step * settings.photo.width;
  var least = to_lab(adjusted[first].rgb);
  var most = least;
  for (var column = settings.color_step; column < settings.photo.width; column += settings.color_step) {
    let color = to_lab(adjusted[first + column].rgb);
    least = min(least, color);
    most = max(most, color);
  }
  row_extents[row] = ColorExtent(least, most);
}

@compute @workgroup_size(1)
fn join_rows() {
  var all = row_extents[0];
  for (var row = 1u; row < measured_rows(); row++) {
    all.least = min(all.least, row_extents[row].least);
    all.most = max(all.most, row_extents[row].most);
  }
  extent = all;
}
