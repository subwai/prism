// Converts a pixel of a photo stored with 8 bits a channel in sRGB or Display P3, as nearly all are, to the
// working space. As `screen_colors.rs` does.

// Steps in the table of each channel: one for each stored value.
const STORED_VALUES = 256u;

fn light_of_stored_channel(pixel: u32, channel: u32) -> f32 {
  let byte = pixel * 3u + channel;
  let value = (photo[byte / 4u] >> (byte % 4u * 8u)) & 0xffu;
  return tables[photo_source.first_screen_light + channel * STORED_VALUES + value];
}

fn unpack_stored(pixel: u32) -> vec3f {
  let light = vec3f(
    light_of_stored_channel(pixel, 0u),
    light_of_stored_channel(pixel, 1u),
    light_of_stored_channel(pixel, 2u),
  );
  let color = transform_color(photo_source.to_working_space, light);
  return clamp(color, vec3f(0.0), vec3f(1.0));
}
