// Ends the shrinking of a photo before its edits. It leaves three numbers a pixel without gaps, as
// `photo_source.wgsl` reads a photo in the working space.

@group(0) @binding(3) var<storage, read_write> shrunk: array<f32>;

@compute @workgroup_size(GROUP_SIZE)
fn store_shrunk_photo(
  @builtin(global_invocation_id) id: vec3u,
  @builtin(num_workgroups) groups: vec3u,
) {
  let number = item_number(id, groups);
  let width = shrinking.to.width;
  if number >= width * shrinking.to.height {
    return;
  }
  let color = shrunk_color(vec2u(number % width, number / width));
  shrunk[number * 3u] = color.r;
  shrunk[number * 3u + 1u] = color.g;
  shrunk[number * 3u + 2u] = color.b;
}
