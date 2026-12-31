//! A color range: selects pixels whose color is close to a sampled one.
//!
//! Adobe doesn't document how `crs:PointModels` writes the sampled colors. Prism takes them as CIE
//! Lab: lightness, green to red, and blue to yellow, each from 0 to 1, where 0 is the least and 1 the
//! most of it in this photo. Two things speak for that. Lightroom writes the photo's least and most
//! Lab values beside them, as `crs:LabMin` and `crs:LabMax`. And real samples hold numbers such as
//! `0.26 0.03 0.42`, which on a scale that is the same for all photos would be a green no camera
//! records. The parser doesn't read those two, so the photo is measured here instead. That is close,
//! but not the same, as Lightroom measures the photo before its edits.

use super::cie_lab::{Lab, LabConversion};
use crate::LinearImage;
use crate::image_rows::row_at;
use crate::slider::read_one_way_slider;
use crate::smooth_step::smooth_step;

/// How different the last selected color can be, with the amount at 0 and at 100%. A strong red and a
/// strong green are about 1 apart. An estimate, to be tuned against Lightroom.
const REACH: (f32, f32) = (0.05, 0.6);
/// How much of that is fully selected, before it fades out.
const FULL_PART: f32 = 0.5;
/// How much a difference in lightness counts, compared with one in color. Little, so the shaded side
/// of a red car is selected with the rest.
const LIGHTNESS_WEIGHT: f32 = 0.3;
/// About how many pixels are looked at along the longer edge, to find the photo's range of colors.
const MEASURED_EDGE: usize = 1024;
/// Turns the amount, from 0 to 1, into a slider's scale.
const PERCENT: f64 = 100.0;

/// The colors near some samples.
pub struct ColorRange {
  conversion: LabConversion,
  samples: Vec<Lab>,
  /// How different the last selected color is.
  reach: f32,
}

impl ColorRange {
  /// `samples` are on the scale of `image`'s own colors, and `amount` goes from 0 to 1.
  pub fn new(samples: &[(f64, f64, f64)], amount: f64, image: &LinearImage) -> Self {
    let conversion = LabConversion::new();
    let (least, most) = measure_range(image, &conversion);
    let samples = samples
      .iter()
      .map(|(lightness, red, yellow)| {
        let sample = [*lightness as f32, *red as f32, *yellow as f32];
        std::array::from_fn(|part| least[part] + (most[part] - least[part]) * sample[part])
      })
      .collect();
    let amount = read_one_way_slider(Some(amount * PERCENT), 0.0);
    Self {
      conversion,
      samples,
      reach: REACH.0 + (REACH.1 - REACH.0) * amount,
    }
  }

  /// Writes how strongly each color of a row is selected.
  pub fn fill_row(&self, row: &[[f32; 3]], strengths: &mut [f32]) {
    for (color, strength) in row.iter().zip(strengths) {
      let color = self.conversion.to_lab(*color);
      let nearest = self
        .samples
        .iter()
        .map(|sample| difference(color, *sample))
        .fold(f32::INFINITY, f32::min);
      *strength = 1.0 - smooth_step(self.reach * FULL_PART, self.reach, nearest);
    }
  }
}

/// How different two colors look.
fn difference(one: Lab, other: Lab) -> f32 {
  let [lightness, red, yellow]: Lab = std::array::from_fn(|part| one[part] - other[part]);
  let lightness = lightness * LIGHTNESS_WEIGHT;
  (lightness * lightness + red * red + yellow * yellow).sqrt()
}

/// The least and the most of each part of Lab in `image`, from some of its pixels.
fn measure_range(image: &LinearImage, conversion: &LabConversion) -> (Lab, Lab) {
  let (width, height) = (image.width() as usize, image.height() as usize);
  let step = width.max(height).div_ceil(MEASURED_EDGE);
  let (mut least, mut most) = ([f32::INFINITY; 3], [f32::NEG_INFINITY; 3]);
  for y in (0..height).step_by(step) {
    for color in row_at(image, y).iter().step_by(step) {
      let color = conversion.to_lab(*color);
      for part in 0..3 {
        least[part] = least[part].min(color[part]);
        most[part] = most[part].max(color[part]);
      }
    }
  }
  (least, most)
}
