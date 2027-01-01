// Lets `finish_photo.wgsl` shrink what `shrink_across.wgsl` left to its finished height.

@group(0) @binding(2) var<storage, read> narrower: array<vec4f>;

fn color_to_finish(pixel: vec2u) -> vec3f {
  let filter_weights = settings.shrinking.rows;
  let start = u32(tables[filter_weights.first_start + pixel.y]);
  let first_weight = filter_weights.first_weight + pixel.y * filter_weights.per_pixel;
  var roots = vec3f(0.0);
  for (var index = 0u; index < filter_weights.per_pixel; index++) {
    let place = (start + index) * settings.finished.width + pixel.x;
    roots += tables[first_weight + index] * narrower[place].rgb;
  }
  roots = max(roots, vec3f(0.0));
  return roots * roots;
}
