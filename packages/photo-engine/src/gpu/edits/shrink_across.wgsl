// Shrinks an image to its finished width, on the square root of its light, as `resize.rs` does.
// `shrink_down.wgsl` does the rest. `lanczos_weights.rs` works out which pixels count, and how much.

@group(0) @binding(2) var<storage, read> cropped: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> narrower: array<vec4f>;

@compute @workgroup_size(GROUP_SIZE)
fn shrink_across(
  @builtin(global_invocation_id) id: vec3u,
  @builtin(num_workgroups) groups: vec3u,
) {
  let number = item_number(id, groups);
  let width = settings.finished.width;
  if number >= width * settings.cropped.height {
    return;
  }
  let row = settings.cropped.first + number / width * settings.cropped.stride;
  let column = number % width;
  let filter_weights = settings.shrinking.columns;
  let start = row + u32(tables[filter_weights.first_start + column]);
  let first_weight = filter_weights.first_weight + column * filter_weights.per_pixel;
  var roots = vec3f(0.0);
  for (var index = 0u; index < filter_weights.per_pixel; index++) {
    roots += tables[first_weight + index] * sqrt(cropped[start + index].rgb);
  }
  narrower[number] = vec4f(roots, 0.0);
}
