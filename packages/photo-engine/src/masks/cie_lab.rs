//! CIE Lab, the color space Lightroom's range masks measure colors in. Like Oklab, it is made so that
//! equal steps look equally large, but it is older, and its numbers differ.

use crate::fast_math::fast_cbrt;
use crate::working_space::{to_pixel_matrix, transform_color, whiten, working_space_to_xyz};

/// Below this much light, the cube root is replaced by a straight line, which isn't endlessly steep
/// at black.
const LINE_END: f32 = 216.0 / 24_389.0;
/// How steep that line is.
const LINE_SLOPE: f32 = 841.0 / 108.0;
/// Where the line starts.
const LINE_START: f32 = 4.0 / 29.0;

/// Lightness, from 0 for black to 1 for white; then how red a color is, below 0 for green; and how
/// yellow, below 0 for blue. All are a hundredth of their usual numbers.
pub type Lab = [f32; 3];

/// Converts colors from the working space to Lab.
pub struct LabConversion {
  /// To CIE XYZ, with white at 1 in all three.
  to_xyz: [[f32; 3]; 3],
}

impl LabConversion {
  pub fn new() -> Self {
    Self {
      to_xyz: to_pixel_matrix(whiten(working_space_to_xyz())),
    }
  }

  pub fn to_lab(&self, color: [f32; 3]) -> Lab {
    let [x, y, z] = transform_color(&self.to_xyz, color).map(even_steps);
    [1.16 * y - 0.16, 5.0 * (x - y), 2.0 * (y - z)]
  }
}

/// The lightness of a luminance, both from 0 for black to 1 for white.
pub fn lightness(luminance: f32) -> f32 {
  1.16 * even_steps(luminance) - 0.16
}

/// Puts light on a scale where equal steps look about equally large.
fn even_steps(light: f32) -> f32 {
  if light > LINE_END {
    fast_cbrt(light)
  } else {
    LINE_SLOPE * light + LINE_START
  }
}
