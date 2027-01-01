// Lets `finish_photo.wgsl` apply the edits for the whole photo itself, so that one program does
// everything to a photo that is neither straightened nor shrunk.

fn color_to_finish(pixel: vec2u) -> vec3f {
  let place = settings.cropped;
  return adjusted_color(pixel + vec2u(place.first % place.stride, place.first / place.stride));
}
