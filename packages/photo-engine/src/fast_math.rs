//! Quicker stand-ins for `cbrt`, `log2` and `exp2`, for steps that need them for every pixel.
//!
//! The standard library calls the system for each, one number at a time and correct to the last
//! digit. These differ from it by less than one part in a million, far less than one step of an 8-bit
//! image, and are plain arithmetic without branches, which the compiler can do for several pixels at
//! once.
//!
//! They use how a 32-bit float is stored: as a sign, then a power of two in 8 bits, and then a
//! fraction in 23 bits. Read as a whole number, its bits therefore grow about evenly with its
//! logarithm.

use std::f32::consts::{LN_2, LOG2_E, SQRT_2};

/// The bits after the power of two.
const FRACTION_BITS: u32 = 23;

/// The cube root, also of negative numbers.
pub fn fast_cbrt(value: f32) -> f32 {
  // A third of the logarithm is that of the cube root, so a third of the bits is a first guess, up to
  // 4% off. The constant makes up for the power of two being stored with 127 added.
  const GUESS_OFFSET: u32 = 0x2a51_4067;
  let size = value.abs();
  let guess = f32::from_bits(size.to_bits() / 3 + GUESS_OFFSET);
  // Halley's method. Each step leaves about the cube of how far off the guess was, where the better
  // known one of Newton and Raphson leaves the square, for the same single division.
  let closer = |root: f32| {
    let cube = root * root * root;
    root * (cube + 2.0 * size) / (2.0 * cube + size)
  };
  let root = closer(closer(guess));
  // The guess for 0 is only close to it.
  let root = if size == 0.0 { 0.0 } else { root };
  root.copysign(value)
}

/// The logarithm to base 2 of a positive number. For 0, whose logarithm is endlessly far down, it is
/// about -127.
pub fn fast_log2(value: f32) -> f32 {
  // Splits the value into a power of two and a rest from √½ to √2.
  let from_half_root = value.to_bits() as i32 - (SQRT_2 / 2.0).to_bits() as i32;
  let power = from_half_root >> FRACTION_BITS;
  let rest = f32::from_bits((value.to_bits() as i32 - (power << FRACTION_BITS)) as u32);
  // The first terms of the series ln(rest) = 2 (s + s³/3 + s⁵/5 + s⁷/7 + …).
  let s = (rest - 1.0) / (rest + 1.0);
  let s2 = s * s;
  let series = 1.0 + s2 * (1.0 / 3.0 + s2 * (1.0 / 5.0 + s2 * (1.0 / 7.0)));
  power as f32 + 2.0 * LOG2_E * s * series
}

/// 2 to the power of `stops`, which count as at least -126 and at most 127.
pub fn fast_exp2(stops: f32) -> f32 {
  // Adding this large number leaves no room for digits after the point, which rounds to a whole one,
  // and puts that in the lowest bits.
  const ROUNDER: f32 = 12_582_912.0;
  let stops = stops.clamp(-126.0, 127.0);
  let shifted = stops + ROUNDER;
  let whole = shifted.to_bits().wrapping_sub(ROUNDER.to_bits());
  let power_of_two = f32::from_bits(whole.wrapping_add(127) << FRACTION_BITS);
  // The rest is from -½ to ½. The first terms of the series e^x = 1 + x + x²/2 + x³/6 + …
  let x = (stops - (shifted - ROUNDER)) * LN_2;
  let series = 1.0
    + x
      * (1.0
        + x * (1.0 / 2.0 + x * (1.0 / 6.0 + x * (1.0 / 24.0 + x * (1.0 / 120.0 + x / 720.0)))));
  power_of_two * series
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::srgb_curve::encode_light;

  /// Numbers from just above 0 to 16, about as many between each two powers of two.
  fn positive_values() -> impl Iterator<Item = f32> {
    let (smallest, largest) = (1e-9_f32.to_bits(), 16.0_f32.to_bits());
    (smallest..=largest).step_by(9_973).map(f32::from_bits)
  }

  /// How far off `value` is, as a part of the `exact` one.
  fn relative_error(value: f32, exact: f64) -> f64 {
    (f64::from(value) / exact - 1.0).abs()
  }

  /// The number from 0 to 255 an image stores for this much light.
  fn stored_level(light: f32) -> f64 {
    (encode_light(f64::from(light.min(1.0))) * 255.0).round()
  }

  #[test]
  fn cube_roots_are_right_to_one_in_a_million() {
    for value in positive_values() {
      let exact = f64::from(value).cbrt();
      assert!(relative_error(fast_cbrt(value), exact) < 1e-6, "{value}");
      assert_eq!(fast_cbrt(-value), -fast_cbrt(value));
    }
    assert_eq!(fast_cbrt(0.0), 0.0);
    assert_eq!(fast_cbrt(-0.0), 0.0);
  }

  #[test]
  fn logarithms_are_right_to_one_in_a_million() {
    for value in positive_values().filter(|value| *value != 1.0) {
      let exact = f64::from(value).log2();
      assert!(relative_error(fast_log2(value), exact) < 1e-6, "{value}");
    }
    assert_eq!(fast_log2(1.0), 0.0);
    assert!(fast_log2(0.0) < -126.0);
  }

  #[test]
  fn powers_of_two_are_right_to_one_in_a_million() {
    for stops in (-16_000..=16_000).map(|step| step as f32 / 1000.0) {
      let exact = f64::from(stops).exp2();
      assert!(relative_error(fast_exp2(stops), exact) < 1e-6, "{stops}");
    }
    assert_eq!(fast_exp2(0.0), 1.0);
    assert_eq!(fast_exp2(-1000.0), fast_exp2(-126.0));
  }

  #[test]
  fn an_image_stores_the_same_colors_to_within_one_level() {
    for light in positive_values().filter(|light| *light <= 1.0) {
      let root = fast_cbrt(light);
      assert!((stored_level(root * root * root) - stored_level(light)).abs() <= 1.0);
      for amount in [0.1, 0.5, 0.9] {
        let mixed = fast_exp2(amount * fast_log2(light));
        let exact = light.powf(amount);
        assert!((stored_level(mixed) - stored_level(exact)).abs() <= 1.0);
      }
    }
  }
}
