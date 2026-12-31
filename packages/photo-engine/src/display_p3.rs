//! Display P3, the color space of every image this addon makes. It holds what phones and most
//! cameras capture, where sRGB would dull it.

use crate::LinearImage;
use crate::image_rows::row_at;
use crate::parallel_rows::for_each_row;
use crate::srgb_curve::encode_light;
use crate::working_space::{to_pixel_matrix, transform_color};
use image::RgbImage;
use moxcms::ColorProfile;
use std::sync::LazyLock;

/// The Display P3 ICC profile, which tells a viewer how to show an image's colors.
pub fn display_p3_profile() -> Result<Vec<u8>, String> {
  ColorProfile::new_display_p3()
    .encode()
    .map_err(|error| error.to_string())
}

/// Converts a finished image from the working space to Display P3 with 8 bits a channel. Colors
/// that Display P3 can't hold turn into its nearest ones, a channel at a time.
pub fn convert_to_display_p3(image: &LinearImage) -> RgbImage {
  let to_display_p3 = to_pixel_matrix(
    ColorProfile::new_pro_photo_rgb().transform_matrix(&ColorProfile::new_display_p3()),
  );
  let mut converted = RgbImage::new(image.width(), image.height());
  let (pixels, width) = (converted.as_chunks_mut::<3>().0, image.width() as usize);
  for_each_row(
    pixels,
    width,
    || (),
    |(), y, row| {
      for (pixel, color) in row.iter_mut().zip(row_at(image, y)) {
        *pixel = transform_color(&to_display_p3, *color).map(encode_channel);
      }
    },
  );
  converted
}

/// The stored value of a channel's light, from 0 to 1. Looked up, as working out the curve for
/// every channel of a large photo would take longer than all the other steps.
fn encode_channel(light: f32) -> u8 {
  // Fine enough for the darkest colors, where 20 steps of light share one stored value.
  static STORED_VALUES: LazyLock<Vec<u8>> = LazyLock::new(|| {
    (0..=u16::MAX)
      .map(|step| (encode_light(f64::from(step) / f64::from(u16::MAX)) * 255.0).round() as u8)
      .collect()
  });
  // Rust's conversion keeps a value outside 0 to 65,535 within it.
  STORED_VALUES[usize::from((light * f32::from(u16::MAX)).round() as u16)]
}
