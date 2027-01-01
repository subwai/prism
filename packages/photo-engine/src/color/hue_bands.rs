//! The eight bands of hues Lightroom's color mixer and its black and white mixer have sliders for.
//!
//! The bands overlap: a hue between the middles of two bands belongs partly to each, and the shares
//! add up to 1. So a setting fades out smoothly instead of ending at an edge.

use super::oklab::Oklab;
use crate::smooth_step::smooth_step;
use std::f32::consts::TAU;

/// The middle of each band, as the angle of its hue in Oklab, in degrees: red, orange, yellow, green,
/// aqua, blue, purple and magenta. The first four are measured on photos Lightroom exported. The
/// others are where a screen's colors with those names lie.
const MIDDLES: [f32; 8] = [0.0, 50.0, 95.0, 140.0, 195.0, 264.0, 294.0, 328.0];

/// How strong a color must be for its hue to count fully. Below this it counts less and less, down to
/// nothing for grey, whose hue is only noise.
pub const CLEAR_HUE_CHROMA: f32 = 0.1;

/// Steps in a table over all hues. Each is under a third of a degree, too small to see.
pub const STEPS: usize = 2048;

/// A setting for each band, from red to magenta.
pub type BandValues = [f32; 8];

/// Where the bands lie among Oklab's hues.
pub struct HueBands {
  /// The middle of each band, as an angle from 0 to a full turn, each larger than the one before.
  middles: BandValues,
}

impl HueBands {
  pub fn new() -> Self {
    Self {
      middles: MIDDLES.map(f32::to_radians),
    }
  }

  /// The angle from the middle of each band to that of the next one.
  pub fn distances_to_next(&self) -> BandValues {
    std::array::from_fn(|band| {
      let next = self.middles[(band + 1) % self.middles.len()];
      (next - self.middles[band]).rem_euclid(TAU)
    })
  }

  /// The setting for a hue, from those of the two bands it lies between.
  pub fn blend(&self, values: &BandValues, angle: f32) -> f32 {
    let distances = self.distances_to_next();
    // The band whose middle is the last one before the hue.
    let band = (0..values.len())
      .find(|&band| (angle - self.middles[band]).rem_euclid(TAU) < distances[band])
      .unwrap_or(0);
    let past_middle = (angle - self.middles[band]).rem_euclid(TAU);
    let share_of_next = smooth_step(0.0, distances[band], past_middle);
    let next = values[(band + 1) % values.len()];
    values[band] + (next - values[band]) * share_of_next
  }
}

/// A value for every hue, kept as a table, as working it out for every pixel would be slow.
///
/// Its steps go around a square standing on its corner rather than around a circle, as finding where
/// a color lies on a square takes no trigonometry.
pub struct HueTable<T>(pub Vec<T>);

impl<T> HueTable<T> {
  /// Tabulates `value_at`, which takes a hue as an angle.
  pub fn new(value_at: impl Fn(f32) -> T) -> Self {
    let values = (0..STEPS).map(|step| {
      let (a, b) = point_on_square(step as f32 / STEPS as f32 * 4.0);
      value_at(angle_of(a, b))
    });
    Self(values.collect())
  }

  /// The value for the hue of `color`.
  pub fn value_for(&self, color: Oklab) -> &T {
    let step = (place_on_square(color.a, color.b) / 4.0 * STEPS as f32 + 0.5) as usize;
    &self.0[step % STEPS]
  }
}

/// Where the line from grey through a color crosses the square whose corners are 1 away from grey,
/// from 0 to 4: 0 is the corner at the right, on `a`, and each side is 1 long. Grey itself is at 0.
fn place_on_square(a: f32, b: f32) -> f32 {
  let size = a.abs() + b.abs();
  if size == 0.0 {
    return 0.0;
  }
  let from_right_corner = 1.0 - a / size;
  if b >= 0.0 {
    from_right_corner
  } else {
    4.0 - from_right_corner
  }
}

/// The `a` and `b` of a place on that square.
fn point_on_square(place: f32) -> (f32, f32) {
  let a = (place - 2.0).abs() - 1.0;
  let b = 1.0 - a.abs();
  (a, if place <= 2.0 { b } else { -b })
}

/// How much the hue of a color of this strength counts, from 0 to 1.
pub fn hue_clarity(chroma: f32) -> f32 {
  smooth_step(0.0, CLEAR_HUE_CHROMA, chroma)
}

/// The hue of a color with this `a` and `b`, as an angle from 0 to a full turn.
fn angle_of(a: f32, b: f32) -> f32 {
  b.atan2(a).rem_euclid(TAU)
}
