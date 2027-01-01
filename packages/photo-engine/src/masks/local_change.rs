//! What a mask group's sliders do to the photo, before its area says where. They are the steps for
//! the whole photo, with a shorter list of settings, and clarity.
//!
//! All but saturation change the light of the scene. So the curve of a finished photo is taken off
//! before them, and put back after.

use super::clarity::Clarity;
use crate::LinearImage;
use crate::adjustments::{LocalAdjustments, ToneAdjustment};
use crate::brightness_stops::{StopsRoom, measure_scene_areas};
use crate::color::color_changes::change_strength;
use crate::color::oklab::OklabConversion;
use crate::guided_filter::GuidedFilter;
use crate::scene_light::restore_scene_light;
use crate::slider::{check_numbers, read_slider};
use crate::tone::{ToneChange, changes_tone};
use crate::white_balance::{correct, relative_correction};
use std::cell::LazyCell;

/// The sliders of a group, made ready for any photo. A part is `None` when its sliders are at 0.
pub struct LocalChange {
  pub scene_light: Option<SceneLightChange>,
  pub saturation: Option<Saturation>,
}

/// The sliders that change the light of the scene.
pub struct SceneLightChange {
  pub clarity: Option<Clarity>,
  /// The matrix that shifts the colors.
  pub white_balance: Option<[[f32; 3]; 3]>,
  /// Also turns the scene's light into that of a finished photo, so it is there with its sliders at 0.
  pub tone: ToneChange,
}

/// The areas of a photo that the sliders of a group go by. One is `None` when no slider needs it.
pub struct LocalAreas {
  for_clarity: Option<GuidedFilter>,
  for_tone: Option<GuidedFilter>,
}

/// How much stronger or paler the colors get.
pub struct Saturation {
  /// From -1 to 1.
  pub amount: f32,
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
    let saturation = read_slider(scale(adjustments.saturation));
    let change = Self {
      scene_light: SceneLightChange::new(
        read_slider(scale(adjustments.clarity)),
        scale(adjustments.temperature).unwrap_or(0.0),
        scale(adjustments.tint).unwrap_or(0.0),
        &tone,
      ),
      saturation: (saturation != 0.0).then(|| Saturation {
        amount: saturation,
        conversion: OklabConversion::new(),
      }),
    };
    (change.scene_light.is_some() || change.saturation.is_some()).then_some(change)
  }

  /// Finds the areas of `image`, which these sliders haven't changed yet.
  pub fn find_areas(&self, image: &LinearImage) -> LocalAreas {
    // Measured once for both, and only if either asks.
    let brightness = LazyCell::new(|| measure_scene_areas(image));
    let scene_light = self.scene_light.as_ref();
    LocalAreas {
      for_clarity: scene_light
        .and_then(|change| change.clarity.as_ref())
        .map(|clarity| clarity.find_areas(&brightness)),
      for_tone: scene_light
        .map(|change| &change.tone)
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
    if let Some(change) = &self.scene_light {
      change.apply_to_row(start, row, areas, room);
    }
    if let Some(Saturation { amount, conversion }) = &self.saturation {
      for color in row {
        let changed = change_strength(conversion.to_oklab(*color), *amount);
        *color = conversion.to_light(changed);
      }
    }
  }
}

impl SceneLightChange {
  /// `None` if all the sliders are at 0. `clarity` goes from -1 to 1.
  fn new(clarity: f32, temperature: f64, tint: f64, tone: &ToneAdjustment) -> Option<Self> {
    let clarity = Clarity::new(clarity);
    let white_balance =
      (temperature != 0.0 || tint != 0.0).then(|| relative_correction(temperature, tint));
    (clarity.is_some() || white_balance.is_some() || changes_tone(tone)).then(|| Self {
      clarity,
      white_balance,
      tone: ToneChange::new(Some(tone), 0.0),
    })
  }

  fn apply_to_row(
    &self,
    start: (usize, usize),
    row: &mut [[f32; 3]],
    areas: &LocalAreas,
    room: &mut StopsRoom,
  ) {
    restore_scene_light(row);
    // First, as it finds detail by comparing the row with the areas of the unchanged photo.
    if let (Some(clarity), Some(areas)) = (&self.clarity, &areas.for_clarity) {
      clarity.apply_to_row(start, row, areas, room);
    }
    if let Some(correction) = &self.white_balance {
      for color in &mut *row {
        *color = correct(correction, *color);
      }
    }
    self
      .tone
      .apply_to_row(start, row, areas.for_tone.as_ref(), room);
  }
}
