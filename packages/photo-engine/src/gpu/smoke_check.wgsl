// Multiplies each number by three and adds one, for `smoke_check.rs`.

@group(0) @binding(0) var<storage, read_write> numbers: array<u32>;

@compute @workgroup_size(64)
fn change_numbers(@builtin(global_invocation_id) id: vec3<u32>) {
  numbers[id.x] = numbers[id.x] * 3u + 1u;
}
