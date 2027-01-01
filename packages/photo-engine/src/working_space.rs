//! The color space every step works in: ProPhoto RGB, in linear light, as 32-bit floats.
//!
//! Linear means that twice the light is twice the number, which is what exposure and white balance
//! need. ProPhoto RGB holds nearly every color a camera can record, so a strong adjustment doesn't
//! cut colors off that a later step would have brought back. Lightroom works in the same colors.

use crate::LinearImage;
use crate::photo_pixels::PhotoPixels;
use crate::screen_colors::ScreenColors;
use image::{DynamicImage, Rgba};
use moxcms::{
  ColorProfile, DataColorSpace, Layout, Matrix3d, ToneReprCurve, TransformOptions, Vector3d,
};

/// How much red, green and blue each add to a color's luminance, how bright it looks. This is the
/// second row of `working_space_to_xyz`, kept as a constant because every pixel needs it.
pub const LUMINANCE_WEIGHTS: [f32; 3] = [0.288_040_2, 0.711_874_1, 0.000_085_7];

/// How bright a color looks, from 0 for black to 1 for white.
pub fn luminance([red, green, blue]: [f32; 3]) -> f32 {
  LUMINANCE_WEIGHTS[0] * red + LUMINANCE_WEIGHTS[1] * green + LUMINANCE_WEIGHTS[2] * blue
}

/// The matrix from this space to CIE XYZ, the space colors are measured in.
pub fn working_space_to_xyz() -> Matrix3d {
  ColorProfile::new_pro_photo_rgb().rgb_to_xyz_matrix()
}

/// Multiplies a color by a matrix.
pub fn transform_color(matrix: &[[f32; 3]; 3], [red, green, blue]: [f32; 3]) -> [f32; 3] {
  matrix.map(|row| row[0] * red + row[1] * green + row[2] * blue)
}

/// `matrix` in the precision pixels have.
pub fn to_pixel_matrix(matrix: Matrix3d) -> [[f32; 3]; 3] {
  matrix.v.map(|row| row.map(|value| value as f32))
}

/// What `matrix` makes of white.
pub fn transform_white(matrix: Matrix3d) -> [f64; 3] {
  matrix.mul_vector(Vector3d { v: [1.0; 3] }).v
}

/// Scales a matrix so that it turns white, 1 in all channels, into exactly 1 in all of them.
pub fn whiten(matrix: Matrix3d) -> Matrix3d {
  let white = transform_white(matrix);
  Matrix3d {
    v: std::array::from_fn(|row| matrix.v[row].map(|value| value / white[row])),
  }
}

/// Converts `image` from the colors its ICC profile describes, unless it is in the ones of a screen,
/// which can be converted quickly later. One with no profile, or one that can't be used, is taken as
/// sRGB, as browsers do. Transparent parts turn white.
pub fn interpret_colors(
  image: DynamicImage,
  color_profile: Option<&[u8]>,
) -> Result<PhotoPixels, String> {
  let is_greyscale = !image.color().has_color();
  let profile = color_profile
    .and_then(|bytes| ColorProfile::new_from_slice(bytes).ok())
    .filter(|profile| match profile.color_space {
      DataColorSpace::Rgb => true,
      DataColorSpace::Gray => is_greyscale,
      // The decoder has already turned CMYK into RGB, so its profile no longer applies.
      _ => false,
    })
    .unwrap_or_else(ColorProfile::new_srgb);

  match (image, ScreenColors::recognize(&profile)) {
    (DynamicImage::ImageRgb8(image), Some(colors)) => Ok(PhotoPixels::Stored { image, colors }),
    (image, _) => {
      let mut image = flatten_onto_white(image);
      convert_colors(&mut image, &profile)?;
      Ok(PhotoPixels::Converted(image))
    }
  }
}

/// Converts every pixel of `image` from `profile` in place, a row at a time, so that a large photo
/// isn't in memory twice.
fn convert_colors(image: &mut LinearImage, profile: &ColorProfile) -> Result<(), String> {
  let is_grey_profile = profile.color_space == DataColorSpace::Gray;
  let source_layout = if is_grey_profile {
    Layout::Gray
  } else {
    Layout::Rgb
  };
  let conversion = profile
    .create_transform_f32(
      source_layout,
      &linear_pro_photo_profile(),
      Layout::Rgb,
      TransformOptions::default(),
    )
    .map_err(|error| error.to_string())?;

  let row_length = image.width() as usize * 3;
  let mut source = Vec::with_capacity(row_length);
  for row in image.chunks_exact_mut(row_length) {
    source.clear();
    // A grey pixel's three values are the same, so its profile reads only the first.
    let step = if is_grey_profile { 3 } else { 1 };
    source.extend(row.iter().step_by(step).copied().map(keep_in_range));
    conversion
      .transform(&source, row)
      .map_err(|error| error.to_string())?;
    // Colors outside ProPhoto RGB come out below 0.
    row
      .iter_mut()
      .for_each(|value| *value = keep_in_range(*value));
  }
  Ok(())
}

/// Limits a value to 0 to 1. A TIFF of floating-point numbers can hold anything, even "not a
/// number", which turns to 0 here so that no later step has to expect it.
pub fn keep_in_range(value: f32) -> f32 {
  if value.is_nan() {
    0.0
  } else {
    value.clamp(0.0, 1.0)
  }
}

fn linear_pro_photo_profile() -> ColorProfile {
  let mut profile = ColorProfile::new_pro_photo_rgb();
  // An ICC curve without points is a straight line.
  let linear = Some(ToneReprCurve::Lut(Vec::new()));
  profile.red_trc.clone_from(&linear);
  profile.green_trc.clone_from(&linear);
  profile.blue_trc = linear;
  profile
}

/// Lays an image with transparency on white, as neither JPEG nor a photo's print can show it.
fn flatten_onto_white(image: DynamicImage) -> LinearImage {
  if !image.color().has_alpha() {
    return image.into_rgb32f();
  }
  let transparent = image.into_rgba32f();
  let (width, height) = transparent.dimensions();
  LinearImage::from_fn(width, height, |x, y| {
    let Rgba([red, green, blue, alpha]) = *transparent.get_pixel(x, y);
    image::Rgb([red, green, blue].map(|value| value * alpha + (1.0 - alpha)))
  })
}

#[cfg(test)]
mod tests {
  use super::*;
  use image::RgbImage;

  /// Every 17th value of each channel, so black, white, greys and the strongest colors are among them.
  fn color_patches() -> RgbImage {
    RgbImage::from_fn(256, 16, |x, y| {
      image::Rgb([x / 16, x % 16, y].map(|step| (step * 17) as u8))
    })
  }

  /// The largest difference, of 1, between the quick conversion and that of `moxcms`. The latter is
  /// asked to convert 16-bit values: those hold every 8-bit value exactly, while its conversion of
  /// floating-point numbers rounds them to steps of 1 in 16,384.
  fn largest_difference(profile: &ColorProfile) -> f32 {
    let patches = color_patches();
    let quick = ScreenColors::recognize(profile).unwrap().convert(&patches);

    let stored: Vec<u16> = patches
      .iter()
      .map(|value| u16::from(*value) * 257)
      .collect();
    let mut exact = vec![0_u16; stored.len()];
    profile
      .create_transform_16bit(
        Layout::Rgb,
        &linear_pro_photo_profile(),
        Layout::Rgb,
        TransformOptions::default(),
      )
      .unwrap()
      .transform(&stored, &mut exact)
      .unwrap();
    let differences = quick
      .iter()
      .zip(&exact)
      .map(|(quick, exact)| (quick - f32::from(*exact) / f32::from(u16::MAX)).abs());
    differences.fold(0.0, f32::max)
  }

  #[test]
  fn converts_srgb_and_display_p3_quickly_to_the_same_colors() {
    for profile in [ColorProfile::new_srgb(), ColorProfile::new_display_p3()] {
      assert!(largest_difference(&profile) < 1e-4);
      // The same once it has been written to a file, which rounds its numbers.
      let reread = ColorProfile::new_from_slice(&profile.encode().unwrap()).unwrap();
      assert!(largest_difference(&reread) < 1e-4);
    }
  }

  #[test]
  fn leaves_other_profiles_to_the_general_conversion() {
    for profile in [
      ColorProfile::new_adobe_rgb(),
      ColorProfile::new_pro_photo_rgb(),
      ColorProfile::new_bt2020(),
      ColorProfile::new_display_p3_pq(),
      ColorProfile::new_gray_with_gamma(2.2),
    ] {
      assert!(ScreenColors::recognize(&profile).is_none());
    }
  }
}
