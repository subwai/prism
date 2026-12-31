//! A luminance range: selects pixels by how bright they look.

use super::cie_lab::lightness;
use crate::smooth_step::smooth_step;
use crate::working_space::luminance;

/// The least fade at either end, so that a range without one has no jagged edge.
const LEAST_FADE: f64 = 0.002;

/// Brightnesses from 0, black, to 1, white, in even steps for the eye: middle grey is at 0.5.
pub struct LuminanceRange {
  /// Where the selection starts to fade in.
  fade_in_start: f32,
  /// The darkest brightness that is fully selected.
  min: f32,
  /// The brightest one.
  max: f32,
  /// Where the selection has faded out.
  fade_out_end: f32,
}

impl LuminanceRange {
  /// Selects all from `min` to `max`, and fades out over the two `falloffs`, below and above.
  pub fn new((min, max): (f64, f64), falloffs: (f64, f64)) -> Self {
    Self {
      fade_in_start: (min - falloffs.0.max(LEAST_FADE)) as f32,
      min: min as f32,
      max: max as f32,
      fade_out_end: (max + falloffs.1.max(LEAST_FADE)) as f32,
    }
  }

  /// Writes how strongly each color of a row is selected.
  pub fn fill_row(&self, row: &[[f32; 3]], strengths: &mut [f32]) {
    for (color, strength) in row.iter().zip(strengths) {
      // Highlights that went over white count as white.
      let brightness = lightness(luminance(*color)).min(1.0);
      *strength = smooth_step(self.fade_in_start, self.min, brightness)
        * (1.0 - smooth_step(self.max, self.fade_out_end, brightness));
    }
  }
}
