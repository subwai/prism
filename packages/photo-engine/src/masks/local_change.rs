//! What a mask group's sliders do to the photo, before its area says where. They are the steps for
//! the whole photo, with a shorter list of settings, and clarity.

use super::clarity::Clarity;
use crate::LinearImage;
use crate::adjustments::{LocalAdjustments, ToneAdjustment};
use crate::brightness_stops::{StopsRoom, measure_areas};
use crate::color::color_changes::change_strength;
use crate::color::oklab::OklabConversion;
use crate::guided_filter::GuidedFilter;
use crate::slider::{check_numbers, read_slider};
use crate::tone::ToneChange;
use crate::white_balance::{correct, relative_correction};
use std::cell::LazyCell;

/// The sliders of a group, made ready for any photo. A part is `None` when its sliders are at 0.
pub struct LocalChange {
  clarity: Option<Clarity>,
  /// The matrix that shifts the colors.
  white_balance: Option<[[f32; 3]; 3]>,
  tone: Option<ToneChange>,
  saturation: Option<Saturation>,
}

/// The areas of a photo that the sliders of a group go by. One is `None` when no slider needs it.
pub struct LocalAreas {
  for_clarity: Option<GuidedFilter>,
  for_tone: Option<GuidedFilter>,
}

struct Saturation {
  /// From -1 to 1.
  amount: f32,
  conversion: OklabConversion,
}

/// Checks what can be checked without the photo.
pub fn check(adjustments: &LocalAdjustments) -> Result<(), String> {
  let values = [
    adjustments.exposure,
    adjustments.contrast,
    adjustments.highlights,
    adjustments.shadows,
    adjustments.whites,
    adjustments.blacks,
    adjustments.temperature,
    adjustments.tint,
    adjustments.saturation,
    adjustments.clarity,
    // Prism doesn't apply these two. They work on detail so fine that it is gone in a photo shrunk to
    // the screen.
    adjustments.luminance_noise,
    adjustments.sharpness,
  ];
  check_numbers("mask", &values)
}

impl LocalChange {
  /// Makes the sliders ready, each multiplied by `amount`. `None` if they change nothing.
  pub fn new(adjustments: &LocalAdjustments, amount: f64) -> Option<Self> {
    let scale = |slider: Option<f64>| slider.map(|value| value * amount);
    let tone = ToneAdjustment {
      exposure: scale(adjustments.exposure),
      contrast: scale(adjustments.contrast),
      highlights: scale(adjustments.highlights),
      shadows: scale(adjustments.shadows),
      whites: scale(adjustments.whites),
      blacks: scale(adjustments.blacks),
    };
    let temperature = scale(adjustments.temperature).unwrap_or(0.0);
    let tint = scale(adjustments.tint).unwrap_or(0.0);
    let saturation = read_slider(scale(adjustments.saturation));
    let change = Self {
      clarity: Clarity::new(read_slider(scale(adjustments.clarity))),
      white_balance: (temperature != 0.0 || tint != 0.0)
        .then(|| relative_correction(temperature, tint)),
      tone: ToneChange::new(&tone),
      saturation: (saturation != 0.0).then(|| Saturation {
        amount: saturation,
        conversion: OklabConversion::new(),
      }),
    };
    let changes_something = change.clarity.is_some()
      || change.white_balance.is_some()
      || change.tone.is_some()
      || change.saturation.is_some();
    changes_something.then_some(change)
  }

  /// Finds the areas of `image`, which these sliders haven't changed yet.
  pub fn find_areas(&self, image: &LinearImage) -> LocalAreas {
    // Measured once for both, and only if either asks.
    let brightness = LazyCell::new(|| measure_areas(image));
    LocalAreas {
      for_clarity: self
        .clarity
        .as_ref()
        .map(|clarity| clarity.find_areas(&brightness)),
      for_tone: self
        .tone
        .as_ref()
        .filter(|tone| tone.uses_areas())
        .map(|tone| tone.find_areas(&brightness)),
    }
  }

  /// Applies the sliders to `row`, a row or part of one in the photo `areas` were found in, whose first
  /// pixel is at `start`, across and down.
  pub fn apply_to_row(
    &self,
    start: (usize, usize),
    row: &mut [[f32; 3]],
    areas: &LocalAreas,
    room: &mut StopsRoom,
  ) {
    // First, as it finds detail by comparing the row with the areas of the unchanged photo.
    if let (Some(clarity), Some(areas)) = (&self.clarity, &areas.for_clarity) {
      clarity.apply_to_row(start, row, areas, room);
    }
    if let Some(correction) = &self.white_balance {
      for color in &mut *row {
        *color = correct(correction, *color);
      }
    }
    if let Some(tone) = &self.tone {
      tone.apply_to_row(start, row, areas.for_tone.as_ref(), room);
    }
    if let Some(Saturation { amount, conversion }) = &self.saturation {
      for color in row {
        let changed = change_strength(conversion.to_oklab(*color), *amount);
        *color = conversion.to_light(changed);
      }
    }
  }
}
