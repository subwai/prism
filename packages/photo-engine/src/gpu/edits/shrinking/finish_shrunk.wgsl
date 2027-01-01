// Lets `finish_photo.wgsl` do the second step that shrinks the cropped photo, and finish it at once.

fn color_to_finish(pixel: vec2u) -> vec3f {
  return shrunk_color(pixel);
}
