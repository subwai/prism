//! An image as rows of colors, for steps that work a row at a time.

use crate::LinearImage;
use crate::parallel_rows::for_each_row;

/// How many pixels of a row a step works on in one go, if it takes several loops. The compiler makes
/// short, simple loops change several pixels with each instruction, and what one loop leaves for the
/// next then stays in the processor's nearest memory.
pub const PIXELS_AT_ONCE: usize = 64;

/// The colors of row `y`, from left to right.
pub fn row_at(image: &LinearImage, y: usize) -> &[[f32; 3]] {
  let width = image.width() as usize;
  &image.as_raw().as_chunks::<3>().0[y * width..][..width]
}

/// Changes each row in place with `change`, which is given the row's `y` and its colors. Rows of a
/// large image are changed on several threads, in any order.
pub fn change_rows(image: &mut LinearImage, change: impl Fn(usize, &mut [[f32; 3]]) + Send + Sync) {
  change_rows_with_room(image, || (), |(), y, row| change(y, row));
}

/// The same for a change that needs room to work in, which `make_room` makes; see `for_each_row`.
pub fn change_rows_with_room<Room>(
  image: &mut LinearImage,
  make_room: impl Fn() -> Room + Send + Sync,
  change: impl Fn(&mut Room, usize, &mut [[f32; 3]]) + Send + Sync,
) {
  let width = image.width() as usize;
  for_each_row(image.as_chunks_mut::<3>().0, width, make_room, change);
}
