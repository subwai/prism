//! Display P3, the color space of every image this addon makes. It holds what phones and most
//! cameras capture, where sRGB would dull it.

use crate::LinearImage;
use crate::working_space::{to_pixel_matrix, transform_color};
use image::{Rgb, RgbImage};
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
  for (color, linear) in converted.pixels_mut().zip(image.pixels()) {
    *color = Rgb(transform_color(&to_display_p3, linear.0).map(encode_channel));
  }
  converted
}

/// The stored value of a channel's light, from 0 to 1. Looked up, as working out the curve for
/// every channel of a large photo would take longer than all the other steps.
fn encode_channel(light: f32) -> u8 {
  // Fine enough for the darkest colors, where 20 steps of light share one stored value.
  static STORED_VALUES: LazyLock<Vec<u8>> = LazyLock::new(|| {
    (0..=u16::MAX)
      .map(|step| (display_p3_curve(f64::from(step) / f64::from(u16::MAX)) * 255.0).round() as u8)
      .collect()
  });
  // Rust's conversion keeps a value outside 0 to 65,535 within it.
  STORED_VALUES[usize::from((light * f32::from(u16::MAX)).round() as u16)]
}

/// The curve Display P3 shares with sRGB: a power of 2.4 with a straight start.
fn display_p3_curve(light: f64) -> f64 {
  if light <= 0.003_130_8 {
    light * 12.92
  } else {
    1.055 * light.powf(1.0 / 2.4) - 0.055
  }
}
