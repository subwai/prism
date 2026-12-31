//! Color conversion to Display P3, the color space of every image this addon makes. It holds what
//! phones and most cameras capture, where sRGB would dull it.

use crate::Rgb16Image;
use image::{DynamicImage, Rgba};
use moxcms::{ColorProfile, DataColorSpace, Layout, TransformOptions};

/// The Display P3 ICC profile, which tells a viewer how to show an image's colors.
pub fn display_p3_profile() -> Result<Vec<u8>, String> {
  ColorProfile::new_display_p3()
    .encode()
    .map_err(|error| error.to_string())
}

/// Converts `image` from the colors its ICC profile describes. One with no profile, or one that
/// can't be used, is taken as sRGB, as browsers do. Transparent parts turn white.
pub fn convert_to_display_p3(
  image: DynamicImage,
  color_profile: Option<&[u8]>,
) -> Result<Rgb16Image, String> {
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

  let mut image = flatten_onto_white(image);
  convert_colors(&mut image, &profile)?;
  Ok(image)
}

/// Converts every pixel of `image` from `profile` in place, a row at a time, so that a large photo
/// isn't in memory twice.
fn convert_colors(image: &mut Rgb16Image, profile: &ColorProfile) -> Result<(), String> {
  let is_grey_profile = profile.color_space == DataColorSpace::Gray;
  let source_layout = if is_grey_profile {
    Layout::Gray
  } else {
    Layout::Rgb
  };
  let options = TransformOptions {
    // Fixed point is faster, but shows as bands in the smooth parts of a 16-bit photo.
    prefer_fixed_point: false,
    ..TransformOptions::default()
  };
  let conversion = profile
    .create_transform_16bit(
      source_layout,
      &ColorProfile::new_display_p3(),
      Layout::Rgb,
      options,
    )
    .map_err(|error| error.to_string())?;

  let row_length = image.width() as usize * 3;
  let mut source = Vec::with_capacity(row_length);
  for row in image.chunks_exact_mut(row_length) {
    source.clear();
    if is_grey_profile {
      // A grey pixel's three values are the same.
      source.extend(row.iter().step_by(3));
    } else {
      source.extend_from_slice(row);
    }
    conversion
      .transform(&source, row)
      .map_err(|error| error.to_string())?;
  }
  Ok(())
}

/// Lays an image with transparency on white, as neither JPEG nor a photo's print can show it.
fn flatten_onto_white(image: DynamicImage) -> Rgb16Image {
  if !image.color().has_alpha() {
    return image.into_rgb16();
  }
  let transparent = image.into_rgba16();
  let (width, height) = transparent.dimensions();
  Rgb16Image::from_fn(width, height, |x, y| {
    let Rgba([red, green, blue, alpha]) = *transparent.get_pixel(x, y);
    image::Rgb([red, green, blue].map(|value| blend_onto_white(value, alpha)))
  })
}

fn blend_onto_white(value: u16, alpha: u16) -> u16 {
  let (value, alpha, white) = (u64::from(value), u64::from(alpha), u64::from(u16::MAX));
  ((value * alpha + white * (white - alpha)) / white) as u16
}
