// Converts a whole photo to the working space, for programs that read each pixel many times.

@group(0) @binding(3) var<storage, read_write> converted: array<vec4f>;

@compute @workgroup_size(GROUP_SIZE)
fn convert_photo(
  @builtin(global_invocation_id) id: vec3u,
  @builtin(num_workgroups) groups: vec3u,
) {
  let number = item_number(id, groups);
  if number >= arrayLength(&converted) {
    return;
  }
  converted[number] = vec4f(photo_color(number), 0.0);
}
