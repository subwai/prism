//! What a sensor with a Bayer pattern recorded, as nearly every camera's has one.
//!
//! Such a sensor sees no colors, only how much light reached each pixel. So a filter lies over each that
//! lets through either red, green or blue. They repeat every 2 × 2 pixels: one red, one blue, and two
//! green at opposite corners, as the eye sees detail mostly by its green. Every pixel then needs the two
//! colors it didn't record from the pixels around it, which is called demosaicing. `demosaic` does that on
//! the processor, and `demosaic_bayer.wgsl` on the graphics card, with the same numbers.

pub mod blown_out;
pub mod demosaic;

/// The sensor's data inside the camera's frame, and what turns it into colors.
///
/// The lists of four are for the 2 × 2 pixels the filters repeat over: top left, top right, bottom left
/// and bottom right.
pub struct BayerMosaic {
  /// One number for each pixel, row after row. Twice the light is twice as far above black.
  pub values: Vec<u16>,
  pub width: u32,
  pub height: u32,
  /// The color each filter lets through: 0 for red, 1 for green and 2 for blue.
  pub filters: [usize; 4],
  /// The number that stands for black.
  pub black: [f32; 4],
  /// What makes light of a number above black, with the camera's white balance.
  pub gains: [f32; 4],
  /// The light of a pixel that is full. It is 1 for the color that fills up first under a white light,
  /// mostly green, and more for the others: those still tell bright tones apart where green can't.
  pub brightest: [f32; 4],
  /// From that light to the working space. White stays white.
  pub to_working_space: [[f32; 3]; 3],
}

impl BayerMosaic {
  /// The width and height of the photo this makes, where half an edge is rounded up.
  pub fn developed_size(&self, half_size: bool) -> (u32, u32) {
    if half_size {
      (self.width.div_ceil(2), self.height.div_ceil(2))
    } else {
      (self.width, self.height)
    }
  }

  /// The light of a full red, green and blue pixel.
  pub fn brightest_color(&self) -> [f32; 3] {
    let mut brightest = [f32::INFINITY; 3];
    for (color, light) in self.filters.into_iter().zip(self.brightest) {
      brightest[color] = light.min(brightest[color]);
    }
    brightest
  }
}

/// Where in the pattern of 2 × 2 filters a pixel is.
fn place_in_pattern(x: usize, y: usize) -> usize {
  y % 2 * 2 + x % 2
}

/// `place`, or its mirror image for one a few pixels outside an edge of `length`. The mirror is the
/// outermost pixel itself, so the filter there is of the same color.
fn mirror_into(place: isize, length: usize) -> usize {
  let last = length as isize - 1;
  (last - (last - place.abs()).abs()) as usize
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn mirrors_places_outside_an_edge_onto_the_same_color() {
    let places = (-2..7).map(|place| mirror_into(place, 5));
    assert!(places.eq([2, 1, 0, 1, 2, 3, 4, 3, 2]));
  }
}
