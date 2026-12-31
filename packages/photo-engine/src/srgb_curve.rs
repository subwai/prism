//! The curve sRGB and Display P3 store light with: a power of 2.4 with a straight start. Equal steps
//! of a stored value look about equally large, so Lightroom draws its tone curves on this scale too.

/// The stored value, from 0 to 1, of `light` from 0 to 1.
pub fn encode_light(light: f64) -> f64 {
  if light <= 0.003_130_8 {
    light * 12.92
  } else {
    1.055 * light.powf(1.0 / 2.4) - 0.055
  }
}

/// The light, from 0 to 1, that a stored value from 0 to 1 stands for.
pub fn decode_light(stored: f64) -> f64 {
  if stored <= 0.040_45 {
    stored / 12.92
  } else {
    ((stored + 0.055) / 1.055).powf(2.4)
  }
}
