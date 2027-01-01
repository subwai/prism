// Reads the photo, in the working space. Nearly all photos are stored with 8 bits a channel in sRGB or
// Display P3, and come as their bytes. This converts a pixel each time a program reads it, as
// `screen_colors.rs` does, because keeping all of them converted takes five times the memory.

// Steps in the table of each channel: one for each stored value.
const STORED_VALUES = 256u;

// Three channels a pixel without gaps: bytes, four in each number, or else the bits of 32-bit floats.
@group(0) @binding(2) var<storage, read> photo: array<u32>;

fn light_of_stored_channel(pixel: u32, channel: u32) -> f32 {
  let byte = pixel * 3u + channel;
  let value = (photo[byte / 4u] >> (byte % 4u * 8u)) & 0xffu;
  return tables[settings.first_screen_light + channel * STORED_VALUES + value];
}

fn unpack_stored(pixel: u32) -> vec3f {
  let light = vec3f(
    light_of_stored_channel(pixel, 0u),
    light_of_stored_channel(pixel, 1u),
    light_of_stored_channel(pixel, 2u),
  );
  let color = transform_color(settings.screen_to_working_space, light);
  return clamp(color, vec3f(0.0), vec3f(1.0));
}

fn photo_color(pixel: u32) -> vec3f {
  if settings.is_stored != 0u {
    return unpack_stored(pixel);
  }
  let first = pixel * 3u;
  return bitcast<vec3f>(vec3u(photo[first], photo[first + 1u], photo[first + 2u]));
}
