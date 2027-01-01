//! A linear gradient: nothing on one side, everything on the other, and a fade between two points.

use crate::smooth_step::smooth_step;

/// A gradient on a photo. Its `progress` is 0 where it has faded to nothing, and 1 where it is full.
pub struct LinearGradient {
  /// The progress at the middle of the photo's first pixel.
  pub first: f32,
  /// How much the progress grows with each pixel to the right.
  pub per_column: f32,
  /// How much it grows with each pixel down.
  pub per_row: f32,
}

impl LinearGradient {
  /// `zero` and `full` are the points it fades between, across and down, as fractions of the photo's
  /// `size` in pixels.
  pub fn new(zero: (f64, f64), full: (f64, f64), (width, height): (f64, f64)) -> Self {
    let zero = (zero.0 * width, zero.1 * height);
    // In pixels, so that the lines of equal strength are square to the line between the points.
    let (across, down) = (full.0 * width - zero.0, full.1 * height - zero.1);
    // Not 0, even if both points are the same.
    let length_squared = (across * across + down * down).max(f64::EPSILON);
    let (per_column, per_row) = (across / length_squared, down / length_squared);
    Self {
      first: ((0.5 - zero.0) * per_column + (0.5 - zero.1) * per_row) as f32,
      per_column: per_column as f32,
      per_row: per_row as f32,
    }
  }

  /// Writes how strong the gradient is at each pixel of row `y`.
  pub fn fill_row(&self, y: usize, strengths: &mut [f32]) {
    let row_start = self.first + y as f32 * self.per_row;
    for (x, strength) in strengths.iter_mut().enumerate() {
      *strength = smooth_step(0.0, 1.0, row_start + x as f32 * self.per_column);
    }
  }
}
