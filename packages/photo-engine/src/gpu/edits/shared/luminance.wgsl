// How bright a color looks, as `working_space.rs` weighs its channels.

override RED_LUMINANCE: f32;
override GREEN_LUMINANCE: f32;
override BLUE_LUMINANCE: f32;

fn luminance(color: vec3f) -> f32 {
  return dot(vec3f(RED_LUMINANCE, GREEN_LUMINANCE, BLUE_LUMINANCE), color);
}
