// Works out the colors of a RAW photo from a sensor with a Bayer pattern, which recorded one color a pixel,
// as `bayer.rs` and the modules below it do. They explain the method.

override NEARLY_FULL: f32;

// How much the pixels around one count for a color it is missing.
override GREEN_CENTER: f32;
override GREEN_NEAR: f32;
override GREEN_FAR: f32;
override ALONG_CENTER: f32;
override ALONG_NEAR: f32;
override ALONG_CORNER: f32;
override ALONG_FAR_ALONG: f32;
override ALONG_FAR_ACROSS: f32;
override OPPOSITE_CENTER: f32;
override OPPOSITE_CORNER: f32;
override OPPOSITE_FAR: f32;

// The color of half the filters.
const GREEN = 1u;
// The numbers of red and blue added up, so one taken from it leaves the other.
const RED_AND_BLUE = 2u;

// Where in the pattern of 2 × 2 filters a pixel is.
fn place_in_pattern(pixel: vec2u) -> u32 {
  return pixel.y % 2u * 2u + pixel.x % 2u;
}

// The light the sensor recorded at a pixel. One just outside an edge is the mirror image of one inside,
// behind a filter of the same color.
fn sensor_light(pixel: vec2i) -> f32 {
  let last = vec2i(vec2u(photo_source.sensor_width, photo_source.sensor_height)) - 1;
  let inside = vec2u(last - abs(last - abs(pixel)));
  let number = inside.y * photo_source.sensor_width + inside.x;
  let value = (photo[number / 2u] >> (number % 2u * 16u)) & 0xffffu;
  let place = place_in_pattern(inside);
  let light = (f32(value) - photo_source.black[place]) * photo_source.gains[place];
  return clamp(light, 0.0, photo_source.brightest[place]);
}

// Turns the light the sensor saw into the working space. Channels that were full rise with the others.
fn sensor_to_working_space(light: vec3f) -> vec3f {
  let part = light / photo_source.brightest_color.rgb;
  let fullness = clamp((part - NEARLY_FULL) / (1.0 - NEARLY_FULL), vec3f(0.0), vec3f(1.0));
  let others = (light.gbr + light.brg) / 2.0;
  let raised = light + max(others - light, vec3f(0.0)) * fullness;
  let all_full = min(min(fullness.r, fullness.g), fullness.b);
  let strongest = max(max(raised.r, raised.g), raised.b);
  let restored = raised + (strongest - raised) * all_full;
  return max(transform_color(photo_source.to_working_space, restored), vec3f(0.0));
}

fn guess_along(center: f32, near: f32, corners: f32, far_along: f32, far_across: f32) -> f32 {
  return ALONG_CENTER * center + ALONG_NEAR * near + ALONG_CORNER * corners
    + ALONG_FAR_ALONG * far_along + ALONG_FAR_ACROSS * far_across;
}

// The color of a pixel at full size.
fn demosaic(pixel: vec2u) -> vec3f {
  let at = vec2i(pixel);
  let center = sensor_light(at);
  let beside = sensor_light(at + vec2i(-1, 0)) + sensor_light(at + vec2i(1, 0));
  let over_and_under = sensor_light(at + vec2i(0, -1)) + sensor_light(at + vec2i(0, 1));
  let corners = sensor_light(at + vec2i(-1, -1)) + sensor_light(at + vec2i(1, -1))
    + sensor_light(at + vec2i(-1, 1)) + sensor_light(at + vec2i(1, 1));
  let far_beside = sensor_light(at + vec2i(-2, 0)) + sensor_light(at + vec2i(2, 0));
  let far_over_and_under = sensor_light(at + vec2i(0, -2)) + sensor_light(at + vec2i(0, 2));

  let place = place_in_pattern(pixel);
  let own_color = photo_source.filters[place];
  var light = vec3f(0.0);
  light[own_color] = center;
  if own_color == GREEN {
    // The next pixel along the row has the other place in the same row of the pattern.
    let color_beside = photo_source.filters[place ^ 1u];
    light[color_beside] = guess_along(center, beside, corners, far_beside, far_over_and_under);
    light[RED_AND_BLUE - color_beside] =
      guess_along(center, over_and_under, corners, far_over_and_under, far_beside);
  } else {
    light[GREEN] = GREEN_CENTER * center + GREEN_NEAR * (beside + over_and_under)
      + GREEN_FAR * (far_beside + far_over_and_under);
    light[RED_AND_BLUE - own_color] = OPPOSITE_CENTER * center + OPPOSITE_CORNER * corners
      + OPPOSITE_FAR * (far_beside + far_over_and_under);
  }
  // The corrections can go a little past black, and past the brightest the sensor records.
  return sensor_to_working_space(clamp(light, vec3f(0.0), photo_source.brightest_color.rgb));
}

// The color of a pixel at half size, which 2 × 2 of the sensor's make.
fn demosaic_at_half_size(pixel: vec2u) -> vec3f {
  var light = vec3f(0.0);
  for (var place = 0u; place < 4u; place++) {
    light[photo_source.filters[place]] +=
      sensor_light(vec2i(pixel * 2u + vec2u(place % 2u, place / 2u)));
  }
  // Two pixels recorded green.
  light[GREEN] /= 2.0;
  return sensor_to_working_space(light);
}
