//! Colors where only some of a sensor's channels were full.
//!
//! Under most lights, green fills up first. A bright cloud can then have red and blue that are still
//! rising over a green that has stopped, which would look pink. Cutting all three off at the same light,
//! as LibRaw does, turns it white, but loses the detail red and blue still have. Here, a full channel
//! rises with the others instead. So the cloud stays grey, and a lower exposure or highlights slider
//! brings its detail back.

use crate::working_space::transform_color;

/// From this part of its range on, a channel counts as more and more full.
pub const NEARLY_FULL: f32 = 0.95;

/// Turns a pixel's light, as the sensor saw it, into the working space. `brightest` is the light of a full
/// pixel of each color.
pub fn to_working_space(matrix: &[[f32; 3]; 3], brightest: &[f32; 3], light: [f32; 3]) -> [f32; 3] {
  let restored = restore_full_channels(brightest, light);
  // The strongest colors can end up outside the working space, below 0.
  transform_color(matrix, restored).map(|value| value.max(0.0))
}

/// Raises the channels that are full to the mean of the other two, if that is brighter. Where all are full,
/// nothing is known of the color, so it turns white.
fn restore_full_channels(brightest: &[f32; 3], light: [f32; 3]) -> [f32; 3] {
  let fullness: [f32; 3] = std::array::from_fn(|channel| {
    let part = light[channel] / brightest[channel];
    ((part - NEARLY_FULL) / (1.0 - NEARLY_FULL)).clamp(0.0, 1.0)
  });
  let raised: [f32; 3] = std::array::from_fn(|channel| {
    let others = (light[(channel + 1) % 3] + light[(channel + 2) % 3]) / 2.0;
    light[channel] + (others - light[channel]).max(0.0) * fullness[channel]
  });
  let all_full = fullness[0].min(fullness[1]).min(fullness[2]);
  let strongest = raised[0].max(raised[1]).max(raised[2]);
  raised.map(|value| value + (strongest - value) * all_full)
}

#[cfg(test)]
mod tests {
  use super::*;

  /// A daylight photo's: red and blue are full only at about twice the light of green.
  const BRIGHTEST: [f32; 3] = [2.0, 1.0, 1.6];

  #[test]
  fn leaves_colors_that_are_not_full_alone() {
    for light in [[0.0; 3], [0.5, 0.5, 0.5], [1.8, 0.9, 0.2], [0.1, 0.9, 1.5]] {
      assert_eq!(restore_full_channels(&BRIGHTEST, light), light);
    }
  }

  #[test]
  fn keeps_a_bright_cloud_grey_and_its_detail() {
    let darker = restore_full_channels(&BRIGHTEST, [1.2, 1.0, 1.2]);
    let brighter = restore_full_channels(&BRIGHTEST, [1.4, 1.0, 1.4]);
    assert_eq!(darker, [1.2; 3]);
    assert_eq!(brighter, [1.4; 3]);
  }

  #[test]
  fn turns_what_is_all_full_white() {
    assert_eq!(restore_full_channels(&BRIGHTEST, BRIGHTEST), [2.0; 3]);
  }

  #[test]
  fn never_makes_more_light_darker() {
    // A grey card that gets brighter and brighter, as each channel fills up.
    let mut before = [0.0; 3];
    for step in 0..=300 {
      let light = BRIGHTEST.map(|most| (step as f32 / 100.0).min(most));
      let restored = restore_full_channels(&BRIGHTEST, light);
      for (now, before) in restored.iter().zip(before) {
        assert!(*now >= before - 1e-6, "{restored:?} after {before:?}");
      }
      before = restored;
    }
  }
}
