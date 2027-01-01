//! How much each pixel of a row counts when the row is shrunk, by the Lanczos filter.
//!
//! These are the weights `fast_image_resize` uses on the processor, which keeps them to itself.

use std::f64::consts::PI;

/// How many pixels of the smaller row the filter reaches to each side.
const REACH: f64 = 3.0;

/// Which pixels of a row count for each pixel of a smaller one.
pub struct LanczosWeights {
  /// How many count for each pixel. The same for all, so some weights can be 0.
  pub per_pixel: u32,
  /// For each pixel, the first one that counts.
  pub starts: Vec<u32>,
  /// How much each counts: `per_pixel` weights for each pixel, which add up to 1.
  pub weights: Vec<f32>,
}

impl LanczosWeights {
  /// To shrink rows of `length` pixels to `smaller_length`.
  pub fn new(length: u32, smaller_length: u32) -> Self {
    let scale = f64::from(length) / f64::from(smaller_length);
    let reach = REACH * scale;
    let per_pixel = (reach.ceil() as u32 * 2 + 1).min(length);
    let mut starts = Vec::with_capacity(smaller_length as usize);
    let mut weights = Vec::with_capacity((smaller_length * per_pixel) as usize);
    for pixel in 0..smaller_length {
      // The middle of the smaller pixel, on the larger row.
      let middle = (f64::from(pixel) + 0.5) * scale;
      let start = ((middle - reach).floor().max(0.0) as u32).min(length - per_pixel);
      let counts: Vec<f64> = (start..start + per_pixel)
        .map(|place| lanczos((f64::from(place) + 0.5 - middle) / scale))
        .collect();
      let total: f64 = counts.iter().sum();
      starts.push(start);
      weights.extend(counts.iter().map(|count| (count / total) as f32));
    }
    Self {
      per_pixel,
      starts,
      weights,
    }
  }
}

/// The filter: a wave that fades out over `REACH` pixels to each side.
fn lanczos(distance: f64) -> f64 {
  if distance.abs() < REACH {
    wave(distance) * wave(distance / REACH)
  } else {
    0.0
  }
}

/// sin(πx) / πx, which is 1 at 0.
fn wave(x: f64) -> f64 {
  if x == 0.0 {
    1.0
  } else {
    (PI * x).sin() / (PI * x)
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use fast_image_resize::{IntoImageView, Resizer};
  use image::{DynamicImage, Rgb, Rgb32FImage};

  /// A row with an edge every 7 pixels.
  fn value_at(place: u32) -> f32 {
    if place / 7 % 2 == 0 { 0.1 } else { 0.9 }
  }

  /// What the processor shrinks that row to.
  fn shrink_on_processor(length: u32, smaller_length: u32) -> Vec<f32> {
    let row = Rgb32FImage::from_fn(length, 1, |x, _| Rgb([value_at(x); 3]));
    let row = DynamicImage::ImageRgb32F(row);
    let mut smaller = DynamicImage::new(smaller_length, 1, row.color());
    assert_eq!(smaller.pixel_type(), row.pixel_type());
    Resizer::new().resize(&row, &mut smaller, None).unwrap();
    smaller
      .into_rgb32f()
      .pixels()
      .map(|pixel| pixel[0])
      .collect()
  }

  #[test]
  fn shrinks_as_the_processor_does() {
    for (length, smaller_length) in [(3750, 2560), (1000, 999), (1500, 100), (9, 4), (2, 1)] {
      let expected = shrink_on_processor(length, smaller_length);
      let row = LanczosWeights::new(length, smaller_length);
      let weights = row.weights.chunks(row.per_pixel as usize);
      for ((start, weights), expected) in row.starts.iter().zip(weights).zip(expected) {
        let shrunk: f32 = (*start..)
          .zip(weights)
          .map(|(place, weight)| value_at(place) * weight)
          .sum();
        assert!((shrunk - expected).abs() < 1e-5, "{shrunk}, not {expected}");
      }
    }
  }
}
