//! How a sensor sees colors, which decides how bright a photo is for each white balance.
//!
//! A sensor's red, green and blue all fill up at the same number, but a white card fills them
//! unevenly: under a warm bulb, red is full long before blue. Setting the white balance raises the
//! channels that lag behind until the card is white. The card is white at its brightest once its first
//! channel is full, so another light means another brightness for the whole photo.

use crate::working_space::working_space_to_xyz;
use moxcms::{Chromaticity, Matrix3d, Vector3d};

/// A sensor's colors, and the light its photo was developed for.
pub struct SensorColors {
  /// From what the sensor records to CIE XYZ, the space colors are measured in.
  to_xyz: Matrix3d,
  /// The color of the light the photo shows as white.
  as_shot_white: Chromaticity,
}

impl SensorColors {
  /// A photo that is already finished, such as a JPEG, counts as what a sensor with the colors of the
  /// working space recorded, in the light that space takes for white.
  pub fn of_finished_photo() -> Self {
    Self {
      to_xyz: working_space_to_xyz(),
      as_shot_white: Chromaticity::D50,
    }
  }

  /// `to_xyz` is the sensor's matrix, and `white_card` what it records of a white card in the light the
  /// photo is developed for. `None` if these are damaged and name a light no eye could see.
  pub fn new(to_xyz: Matrix3d, white_card: [f64; 3]) -> Option<Self> {
    let [x, y, z] = to_xyz.mul_vector(Vector3d { v: white_card }).v;
    let is_visible = [x, y, z]
      .iter()
      .all(|value| value.is_finite() && *value > 0.0);
    is_visible.then(|| Self {
      to_xyz,
      as_shot_white: Chromaticity::new((x / (x + y + z)) as f32, (y / (x + y + z)) as f32),
    })
  }

  /// The color of the light the photo shows as white.
  pub fn as_shot_white(&self) -> Chromaticity {
    self.as_shot_white
  }

  /// How much brighter the photo gets when it is developed for `light` instead.
  pub fn gain_for(&self, light: Chromaticity) -> f64 {
    let gain = self.brightest_card(self.as_shot_white) / self.brightest_card(light);
    // A light this sensor could never see, which only damaged metadata can lead to.
    if gain.is_finite() && gain > 0.0 {
      gain
    } else {
      1.0
    }
  }

  /// The luminance of the brightest white card in `light` that the sensor can record.
  fn brightest_card(&self, light: Chromaticity) -> f64 {
    let white = light.to_xyz();
    let card = Vector3d {
      v: [white.x, white.y, white.z].map(f64::from),
    };
    let recorded = self.to_xyz.inverse().mul_vector(card).v;
    let fullest = recorded.into_iter().fold(0.0, f64::max);
    card.v[1] / fullest
  }
}
