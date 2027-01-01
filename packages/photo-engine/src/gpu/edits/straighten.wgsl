// Samples a turned crop's frame into an upright image, as `crop.rs` does.

@group(0) @binding(2) var<storage, read> adjusted: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> cropped: array<vec4f>;

// How much each of four pixels in a row counts for a point `t` of the way from the second to the third.
fn cubic_weights(t: f32) -> vec4f {
  let t2 = t * t;
  let t3 = t2 * t;
  return vec4f(
    2.0 * t2 - t - t3,
    3.0 * t3 - 5.0 * t2 + 2.0,
    4.0 * t2 + t - 3.0 * t3,
    t3 - t2,
  ) / 2.0;
}

// The color of the photo at a point between its pixels, from the 4 × 4 around it.
fn sample_photo(point: vec2f) -> vec3f {
  let before = floor(point);
  let column_weights = cubic_weights(point.x - before.x);
  let row_weights = cubic_weights(point.y - before.y);
  let first = vec2i(before) - 1;
  let last = vec2i(i32(settings.photo.width), i32(settings.photo.height)) - 1;
  var color = vec3f(0.0);
  for (var down = 0; down < 4; down++) {
    let row = u32(clamp(first.y + down, 0, last.y)) * settings.photo.width;
    for (var across = 0; across < 4; across++) {
      let column = u32(clamp(first.x + across, 0, last.x));
      color += row_weights[down] * column_weights[across] * adjusted[row + column].rgb;
    }
  }
  return max(color, vec3f(0.0));
}

@compute @workgroup_size(GROUP_SIZE)
fn straighten(
  @builtin(global_invocation_id) id: vec3u,
  @builtin(num_workgroups) groups: vec3u,
) {
  let number = item_number(id, groups);
  let size = vec2u(settings.cropped.width, settings.cropped.height);
  if number >= size.x * size.y {
    return;
  }
  // From the middle of the result to the middle of this pixel.
  let way = vec2f(vec2u(number % size.x, number / size.x)) + 0.5 - vec2f(size) / 2.0;
  let frame = settings.frame;
  let point = vec2f(
    frame.center_x + way.x * frame.cos - way.y * frame.sin,
    frame.center_y + way.x * frame.sin + way.y * frame.cos,
  );
  cropped[number] = vec4f(sample_photo(point - 0.5), 0.0);
}
