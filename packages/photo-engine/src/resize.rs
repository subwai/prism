//! Shrinks an image to fit a size.

use crate::LinearImage;
use crate::image_rows::change_rows;
use crate::parallel_rows::run_on_threads;
use fast_image_resize::Resizer;
use image::DynamicImage;

/// The width and height an image of a `size` has once its longer edge is at most `max_edge` pixels,
/// keeping its shape. A smaller image stays as it is.
pub fn size_that_fits(size: (u32, u32), max_edge: u32) -> (u32, u32) {
  let (width, height) = size;
  let longer_edge = width.max(height);
  if longer_edge <= max_edge {
    return size;
  }
  let scale = f64::from(max_edge) / f64::from(longer_edge);
  let shrink = |edge: u32| (f64::from(edge) * scale).round().max(1.0) as u32;
  (shrink(width), shrink(height))
}

/// Shrinks `image` to a `size`. One that has it already stays as it is.
pub fn shrink_to(mut image: LinearImage, size: (u32, u32)) -> Result<LinearImage, String> {
  if image.dimensions() == size {
    return Ok(image);
  }
  // Lanczos sharpens edges by going a little past them. In linear light that little is enough to
  // turn the dark side of an edge black, which shows as an outline. The square root spaces tones
  // about as the eye does, and as the files Sharp shrinks for Prism's other thumbnails do.
  change_rows(&mut image, |_, row| {
    for color in row {
      *color = color.map(f32::sqrt);
    }
  });
  let image = DynamicImage::ImageRgb32F(image);
  let mut shrunk = DynamicImage::new_rgb32f(size.0, size.1);
  // Resizes with Lanczos by default, as Sharp does, too.
  run_on_threads(|| Resizer::new().resize(&image, &mut shrunk, None))
    .map_err(|error| error.to_string())?;
  let mut shrunk = shrunk.into_rgb32f();
  change_rows(&mut shrunk, |_, row| {
    for color in row {
      *color = color.map(|root| root.max(0.0) * root.max(0.0));
    }
  });
  Ok(shrunk)
}
