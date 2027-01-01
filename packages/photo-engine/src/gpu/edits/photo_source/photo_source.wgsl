// Reads the photo, in the working space, from the form it comes to the card in. This converts a pixel each
// time a program reads it, because keeping all of them converted takes five to eight times the memory.
//
// `photo_source.rs` writes these settings, and says what each is.

struct PhotoSource {
  to_working_space: ColorMatrix,
  form: u32,
  first_screen_light: u32,
  width: u32,
  sensor_width: u32,
  sensor_height: u32,
  unused_1: u32,
  unused_2: u32,
  unused_3: u32,
  filters: vec4u,
  black: vec4f,
  gains: vec4f,
  brightest: vec4f,
  brightest_color: vec4f,
}

// The forms of a photo.
override CONVERTED: u32;
override STORED: u32;
override BAYER: u32;

// The photo's pixels without gaps, in numbers of 32 bits: each holds a channel in the working space, four
// stored channels, or what two pixels of a Bayer sensor recorded.
@group(0) @binding(2) var<storage, read> photo: array<u32>;
@group(0) @binding(6) var<uniform> photo_source: PhotoSource;

fn converted_color(pixel: u32) -> vec3f {
  let first = pixel * 3u;
  return bitcast<vec3f>(vec3u(photo[first], photo[first + 1u], photo[first + 2u]));
}

// The color of a pixel, by its number. A `switch` can't compare with the numbers Rust gives.
fn photo_color(number: u32) -> vec3f {
  if photo_source.form == CONVERTED {
    return converted_color(number);
  }
  if photo_source.form == STORED {
    return unpack_stored(number);
  }
  let pixel = vec2u(number % photo_source.width, number / photo_source.width);
  if photo_source.form == BAYER {
    return demosaic(pixel);
  }
  return demosaic_at_half_size(pixel);
}
