//! Lightroom's sliders as the steps use them: read as fractions, with nothing left out.

/// The furthest most sliders go: from -100 to 100, or from 0 to 100.
const MAX_SLIDER: f64 = 100.0;

/// A slider that goes both ways, as a number from -1 to 1. One that is left out is 0.
pub fn read_slider(value: Option<f64>) -> f32 {
  (value.unwrap_or(0.0).clamp(-MAX_SLIDER, MAX_SLIDER) / MAX_SLIDER) as f32
}

/// A slider that goes from 0 to 100, as a number from 0 to 1. One that is left out is at `default`,
/// on the slider's own scale.
pub fn read_one_way_slider(value: Option<f64>, default: f64) -> f32 {
  (value.unwrap_or(default).clamp(0.0, MAX_SLIDER) / MAX_SLIDER) as f32
}

/// Checks that none of the values is infinite or "not a number". `name` says which settings they are.
pub fn check_numbers(name: &str, values: &[Option<f64>]) -> Result<(), String> {
  if values.iter().flatten().all(|value| value.is_finite()) {
    Ok(())
  } else {
    Err(format!("The {name} settings must be numbers."))
  }
}
