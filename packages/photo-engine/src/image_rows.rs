//! An image as rows of colors, for steps that work a row at a time.

use crate::LinearImage;

/// The colors of row `y`, from left to right.
pub fn row_at(image: &LinearImage, y: usize) -> &[[f32; 3]] {
  let width = image.width() as usize;
  &image.as_raw().as_chunks::<3>().0[y * width..][..width]
}

/// Changes each row in place with `change`, which is given the row's `y` and its colors.
pub fn change_rows(image: &mut LinearImage, mut change: impl FnMut(usize, &mut [[f32; 3]])) {
  let width = image.width() as usize;
  let rows = image.as_chunks_mut::<3>().0.chunks_exact_mut(width);
  for (y, row) in rows.enumerate() {
    change(y, row);
  }
}
