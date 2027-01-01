// Multiplies each number by three and adds one, for `smoke_check.rs`.

@group(0) @binding(0) var<storage, read_write> numbers: array<u32>;

@compute @workgroup_size(GROUP_SIZE)
fn change_numbers(
  @builtin(global_invocation_id) id: vec3u,
  @builtin(num_workgroups) groups: vec3u,
) {
  let number = item_number(id, groups);
  numbers[number] = numbers[number] * 3u + 1u;
}
