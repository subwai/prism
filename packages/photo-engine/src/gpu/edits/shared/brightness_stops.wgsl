// How bright a color is, in stops, as `brightness_stops.rs` measures it.

override DARKEST_STOPS: f32;

fn brightness_in_stops(color: vec3f) -> f32 {
  return max(log2(max(luminance(color), TINIEST_LIGHT)), DARKEST_STOPS);
}
