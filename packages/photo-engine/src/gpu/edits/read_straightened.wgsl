// Lets `finish_photo.wgsl` read what `straighten.wgsl` left, when that has its finished size already.

@group(0) @binding(2) var<storage, read> cropped: array<vec4f>;

fn color_to_finish(pixel: vec2u) -> vec3f {
  return cropped[pixel.y * settings.finished.width + pixel.x].rgb;
}
