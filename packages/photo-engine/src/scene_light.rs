//! The curve between the light of a scene and a finished photo, and its way back.
//!
//! A sensor records the light of the scene as it was, which looks dark and flat on a screen. A
//! finished photo has a curve applied that brightens its middle tones and lets its highlights fade
//! out gently, as film did. Lightroom applies its own to RAW photos. Cameras apply a similar one to
//! their JPEGs.
//!
//! Exposure and white balance are about the scene's light, so they come before this curve. For a
//! photo that already has it, such as a JPEG, Lightroom takes the curve off first and puts it back
//! after. That is why an exposure of -1 there darkens the middle tones by more than a stop, and the
//! highlights by less.

use crate::curve_table::CurveTable;
use crate::monotone_spline::MonotoneSpline;
use crate::srgb_curve::{decode_light, encode_light};
use std::sync::LazyLock;

/// The end of the scale the points below are on.
const GRID_END: f64 = 255.0;
/// The curve, as the values sRGB would store for the scene's light and for the finished photo's.
/// Measured on RAW photos of three makes of camera, each with the exposure its file asks for, and on
/// a JPEG with a changed exposure, all exported by Lightroom. One curve fits all of them.
const POINTS: [(f64, f64); 12] = [
  (0.0, 0.0),
  (8.0, 3.0),
  (18.0, 9.5),
  (31.0, 22.5),
  (46.0, 46.0),
  (66.0, 81.0),
  (92.0, 125.5),
  (122.0, 172.0),
  (158.0, 208.0),
  (199.0, 234.5),
  (230.0, 246.0),
  (255.0, 255.0),
];

static CURVE: LazyLock<MonotoneSpline> =
  LazyLock::new(|| MonotoneSpline::through(&POINTS.map(to_fractions)));
/// The same curve, drawn from its output to its input.
pub static INVERSE: LazyLock<CurveTable> =
  LazyLock::new(|| CurveTable::new(1.0, |light| find_scene_light(f64::from(light)) as f32));

/// The curve itself, for whole rows.
pub static FINISH: LazyLock<CurveTable> = LazyLock::new(|| CurveTable::new(1.0, finish_light));

/// How often the range that holds an answer is halved. That leaves less than one in 10 million.
const HALVINGS: usize = 24;

fn to_fractions((input, output): (f64, f64)) -> (f64, f64) {
  (input / GRID_END, output / GRID_END)
}

/// How bright the scene's light is in a finished photo. Both go from 0 to 1, for white.
pub fn finish_light(scene_light: f32) -> f32 {
  decode_light(CURVE.value_at(encode_light(f64::from(scene_light)))) as f32
}

/// Takes the curve off a row of a finished photo, which leaves the scene's light.
pub fn restore_scene_light(row: &mut [[f32; 3]]) {
  INVERSE.apply_keeping_hue(row);
}

/// Puts the curve back on a row of the scene's light that is at most white.
pub fn finish_scene_light(row: &mut [[f32; 3]]) {
  FINISH.apply_keeping_hue(row);
}

/// The scene's light that `finish_light` turns into `light`. The curve only rises, so the answer is
/// found by halving the range it can lie in.
fn find_scene_light(light: f64) -> f64 {
  let finished = encode_light(light);
  let (mut below, mut above) = (0.0, 1.0);
  for _ in 0..HALVINGS {
    let middle = (below + above) / 2.0;
    if CURVE.value_at(middle) < finished {
      below = middle;
    } else {
      above = middle;
    }
  }
  decode_light((below + above) / 2.0)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn taking_the_curve_off_and_putting_it_back_changes_nothing() {
    let photo: Vec<[f32; 3]> = (0..=255)
      .map(|level| {
        [level, level / 2, level / 4].map(|value| decode_light(f64::from(value) / 255.0) as f32)
      })
      .collect();
    let mut row = photo.clone();
    restore_scene_light(&mut row);
    assert!(row[118][0] < photo[118][0]);
    finish_scene_light(&mut row);
    for (is, was) in row.as_flattened().iter().zip(photo.as_flattened()) {
      let levels_apart = 255.0 * (encode_light(f64::from(*is)) - encode_light(f64::from(*was)));
      assert!(levels_apart.abs() < 0.2, "{is} instead of {was}");
    }
  }
}
