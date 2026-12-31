//! Shrinks an image to fit a size.

use crate::LinearImage;
use fast_image_resize::Resizer;
use image::DynamicImage;

/// Shrinks `image` so its longer edge is at most `max_edge` pixels, keeping its shape. A smaller
/// image stays as it is.
pub fn shrink_to_fit(mut image: LinearImage, max_edge: u32) -> Result<LinearImage, String> {
  let (width, height) = image.dimensions();
  let longer_edge = width.max(height);
  if longer_edge <= max_edge {
    return Ok(image);
  }
  let scale = f64::from(max_edge) / f64::from(longer_edge);
  let shrink = |edge: u32| (f64::from(edge) * scale).round().max(1.0) as u32;

  // Lanczos sharpens edges by going a little past them. In linear light that little is enough to
  // turn the dark side of an edge black, which shows as an outline. The square root spaces tones
  // about as the eye does, and as the files Sharp shrinks for Prism's other thumbnails do.
  image.iter_mut().for_each(|value| *value = value.sqrt());
  let mut shrunk = DynamicImage::new_rgb32f(shrink(width), shrink(height));
  // Resizes with Lanczos by default, as Sharp does, too.
  Resizer::new()
    .resize(&DynamicImage::ImageRgb32F(image), &mut shrunk, None)
    .map_err(|error| error.to_string())?;
  let mut shrunk = shrunk.into_rgb32f();
  shrunk.iter_mut().for_each(|value| {
    let root = value.max(0.0);
    *value = root * root;
  });
  Ok(shrunk)
}
