//! Converts 8-bit photos in sRGB or Display P3, which nearly all are, to the working space quickly.
//!
//! With 8 bits, a channel has only 256 values, so the light each stands for is looked up. A matrix does
//! the rest. The general conversion for ICC profiles works out both for every pixel.

use crate::LinearImage;
use crate::image_rows::change_rows;
use crate::working_space::{keep_in_range, to_pixel_matrix, transform_color};
use image::RgbImage;
use moxcms::ColorProfile;

/// How far a profile's light and colors can be from the standard's to still count as that standard.
/// Programs write the numbers of the same profile with slightly different rounding.
const TOLERANCE: f32 = 0.001;

/// The colors of a screen: how much light each stored value stands for, and which red, green and blue.
pub struct ScreenColors {
  /// The light, from 0 to 1, of each stored value of red, of green and of blue.
  pub light: [Box<[f32; 256]>; 3],
  /// From that light to the working space.
  pub to_working_space: [[f32; 3]; 3],
}

impl ScreenColors {
  /// The colors of `profile` if it describes sRGB or Display P3, and `None` for any other.
  pub fn recognize(profile: &ColorProfile) -> Option<Self> {
    let colors = Self::read(profile)?;
    [ColorProfile::new_srgb(), ColorProfile::new_display_p3()]
      .iter()
      .filter_map(Self::read)
      .any(|standard| colors.is_close_to(&standard))
      .then_some(colors)
  }

  /// Reads a profile made of three curves and a matrix. `None` if it is made of something else.
  fn read(profile: &ColorProfile) -> Option<Self> {
    // Tables of colors, which come before the curves and the matrix when a profile has both.
    let has_color_tables = profile.lut_a_to_b_perceptual.is_some()
      || profile.lut_a_to_b_saturation.is_some()
      || profile.lut_a_to_b_colorimetric.is_some();
    if has_color_tables || !profile.is_matrix_shaper() {
      return None;
    }
    // A newer profile can name its curve by number, in what is called CICP. That comes first.
    let use_cicp = true;
    Some(Self {
      light: [
        profile
          .build_r_linearize_table::<u8, 256, 8>(use_cicp)
          .ok()?,
        profile
          .build_g_linearize_table::<u8, 256, 8>(use_cicp)
          .ok()?,
        profile
          .build_b_linearize_table::<u8, 256, 8>(use_cicp)
          .ok()?,
      ],
      to_working_space: to_pixel_matrix(
        profile.transform_matrix(&ColorProfile::new_pro_photo_rgb()),
      ),
    })
  }

  fn is_close_to(&self, other: &Self) -> bool {
    let is_close = |(one, other): (&f32, &f32)| (one - other).abs() <= TOLERANCE;
    let lights = self.light.iter().zip(&other.light);
    let rows = self.to_working_space.iter().zip(&other.to_working_space);
    lights
      .into_iter()
      .all(|(one, other)| one.iter().zip(other.iter()).all(is_close))
      && rows
        .into_iter()
        .all(|(one, other)| one.iter().zip(other).all(is_close))
  }

  /// Converts a photo stored in these colors to the working space.
  pub fn convert(&self, stored: &RgbImage) -> LinearImage {
    let width = stored.width() as usize;
    let stored_pixels = stored.as_raw().as_chunks::<3>().0;
    let mut converted = LinearImage::new(stored.width(), stored.height());
    change_rows(&mut converted, |y, row| {
      for (color, pixel) in row.iter_mut().zip(&stored_pixels[y * width..]) {
        let light = std::array::from_fn(|channel| self.light[channel][usize::from(pixel[channel])]);
        *color = transform_color(&self.to_working_space, light).map(keep_in_range);
      }
    });
    converted
  }
}
