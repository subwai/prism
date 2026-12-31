//! An image as rows of colors, for steps that work a row at a time.

use crate::LinearImage;

/// The colors of row `y`, from left to right.
pub fn row_at(image: &LinearImage, y: usize) -> &[[f32; 3]] {
  let width = image.width() as usize;
  &image.as_raw().as_chunks::<3>().0[y * width..][..width]
}

/// The rows from top to bottom, to change them in place.
pub fn rows_mut(image: &mut LinearImage) -> impl Iterator<Item = &mut [[f32; 3]]> {
  let width = image.width() as usize;
  image.as_chunks_mut::<3>().0.chunks_exact_mut(width)
}
