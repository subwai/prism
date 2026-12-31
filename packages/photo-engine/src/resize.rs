//! Shrinks an image to fit a size.

use crate::Rgb16Image;
use fast_image_resize::Resizer;
use image::DynamicImage;

/// Shrinks `image` so its longer edge is at most `max_edge` pixels, keeping its shape. A smaller
/// image stays as it is.
pub fn shrink_to_fit(image: Rgb16Image, max_edge: u32) -> Result<Rgb16Image, String> {
  let (width, height) = image.dimensions();
  let longer_edge = width.max(height);
  if longer_edge <= max_edge {
    return Ok(image);
  }
  let scale = f64::from(max_edge) / f64::from(longer_edge);
  let shrink = |edge: u32| (f64::from(edge) * scale).round().max(1.0) as u32;

  let mut shrunk = DynamicImage::new_rgb16(shrink(width), shrink(height));
  // Resizes with Lanczos by default, as Sharp does for Prism's other thumbnails.
  Resizer::new()
    .resize(&DynamicImage::ImageRgb16(image), &mut shrunk, None)
    .map_err(|error| error.to_string())?;
  Ok(shrunk.into_rgb16())
}
