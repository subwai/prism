// Numbers the items a program works on, such as the pixels of a photo, from 0.

// How many items each group works on. `program.rs` starts as many groups as that takes.
const GROUP_SIZE = 64u;

// The card takes only so many groups in a row, so `program.rs` starts several rows of them.
fn item_number(id: vec3u, groups: vec3u) -> u32 {
  return id.y * groups.x * GROUP_SIZE + id.x;
}
