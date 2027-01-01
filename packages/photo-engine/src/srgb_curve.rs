//! The curve sRGB and Display P3 store light with: a power of 2.4 with a straight start. Equal steps
//! of a stored value look about equally large, so Lightroom draws its tone curves on this scale too.

/// Up to this much light, the stored value is the light times `STRAIGHT_SLOPE`.
pub const STRAIGHT_LIGHT: f64 = 0.003_130_8;
pub const STRAIGHT_SLOPE: f64 = 12.92;
/// Above it, the stored value is `CURVE_SCALE * light^(1 / CURVE_POWER) - CURVE_OFFSET`.
pub const CURVE_SCALE: f64 = 1.055;
pub const CURVE_OFFSET: f64 = 0.055;
pub const CURVE_POWER: f64 = 2.4;

/// The stored value, from 0 to 1, of `light` from 0 to 1.
pub fn encode_light(light: f64) -> f64 {
  if light <= STRAIGHT_LIGHT {
    light * STRAIGHT_SLOPE
  } else {
    CURVE_SCALE * light.powf(1.0 / CURVE_POWER) - CURVE_OFFSET
  }
}

/// The light, from 0 to 1, that a stored value from 0 to 1 stands for.
pub fn decode_light(stored: f64) -> f64 {
  if stored <= 0.040_45 {
    stored / STRAIGHT_SLOPE
  } else {
    ((stored + CURVE_OFFSET) / CURVE_SCALE).powf(CURVE_POWER)
  }
}
