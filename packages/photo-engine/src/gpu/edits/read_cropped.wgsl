// Lets `finish_photo.wgsl` read the cropped photo as it is, when that has its finished size already. A
// crop that isn't turned is still a part of the whole photo.

@group(0) @binding(2) var<storage, read> photo_with_crop: array<vec4f>;

fn color_to_finish(pixel: vec2u) -> vec3f {
  let place = settings.cropped;
  return photo_with_crop[place.first + pixel.y * place.stride + pixel.x].rgb;
}
