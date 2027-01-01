//! Lightroom's color settings: the color mixer, vibrance and saturation, or instead of them black and
//! white; and color grading, which tints either. Color grading is a step of its own, as it comes after
//! the vignette.
//!
//! They work on colors in the form of Oklab, which tells how bright, how strong and what hue a color
//! is, close to how people see it. So a stronger color doesn't also look brighter, and a changed hue
//! doesn't also look paler.

pub mod color_changes;
pub mod color_grading;
pub mod color_mixer;
pub mod gray_mixer;
pub mod hue_bands;
pub mod oklab;

use crate::adjustments::ColorAdjustment;
use crate::slider::{check_numbers, read_slider};
use crate::smooth_step::smooth_step;
use color_changes::{STRONGEST_CHROMA, change_strength};
use color_mixer::ColorMixer;
use gray_mixer::GrayMixer;
use hue_bands::HueBands;
use oklab::{Oklab, OklabConversion};

/// How much vibrance at 100 strengthens the palest colors, where saturation at 100 is 1.
pub const VIBRANCE_STRENGTHENING: f32 = 1.25;
/// How much vibrance at -100 weakens them. Under 1, so it leaves them some color.
pub const VIBRANCE_WEAKENING: f32 = 0.8;
/// The hue of skin of any shade, on Lightroom's color wheel, in degrees.
const SKIN_HUE: f32 = 30.0;
/// How near a hue must be to that of skin to be protected at all, as the cosine of the angle between
/// them. This is about 45 degrees.
pub const SKIN_REACH: f32 = 0.7;
/// How much less vibrance changes skin than other colors.
pub const SKIN_PROTECTION: f32 = 0.6;

/// What to do with the colors of a photo.
pub enum Treatment {
  /// Keep them, but change them by the sliders for color.
  Color(ColorSliders),
  /// Turn them to grey.
  BlackAndWhite(GrayMixer),
}

pub struct ColorSliders {
  /// `None` when all its sliders are at 0.
  pub mixer: Option<ColorMixer>,
  /// From -1 to 1.
  pub vibrance: f32,
  /// From -1 to 1.
  pub saturation: f32,
  /// The hue of skin, as a color of strength 1.
  pub skin: Oklab,
}

/// Checks what can be checked without the photo.
pub fn check_color(color: &ColorAdjustment) -> Result<(), String> {
  check_numbers("color", &[color.vibrance, color.saturation])?;
  if let Some(hsl) = &color.hsl {
    color_mixer::check(hsl)?;
  }
  if let Some(gray_mixer) = &color.gray_mixer {
    gray_mixer::check(gray_mixer)?;
  }
  if let Some(grading) = &color.color_grading {
    color_grading::check(grading)?;
  }
  Ok(())
}

/// The color settings but color grading, made ready for any photo.
pub struct ColorChange {
  conversion: OklabConversion,
  pub treatment: Treatment,
}

impl ColorChange {
  /// `None` if all settings are at 0 or left out.
  pub fn new(color: &ColorAdjustment) -> Option<Self> {
    let conversion = OklabConversion::new();
    let treatment = Treatment::new(color, &conversion)?;
    Some(Self {
      conversion,
      treatment,
    })
  }

  /// Applies the settings to the colors of a row.
  pub fn apply_to_row(&self, row: &mut [[f32; 3]]) {
    self
      .conversion
      .change_row(row, |colors, pixels| match &self.treatment {
        Treatment::Color(sliders) => sliders.apply(colors),
        Treatment::BlackAndWhite(mixer) => mixer.turn_to_grey(colors, pixels),
      });
  }
}

impl Treatment {
  /// `None` if the settings leave the colors as they are.
  fn new(color: &ColorAdjustment, conversion: &OklabConversion) -> Option<Self> {
    let bands = HueBands::new();
    if color.convert_to_grayscale == Some(true) {
      let mixer = GrayMixer::new(color.gray_mixer.as_ref(), &bands);
      return Some(Self::BlackAndWhite(mixer));
    }
    let sliders = ColorSliders {
      mixer: color
        .hsl
        .as_ref()
        .and_then(|hsl| ColorMixer::new(hsl, &bands)),
      vibrance: read_slider(color.vibrance),
      saturation: read_slider(color.saturation),
      skin: conversion.wheel_hue(SKIN_HUE),
    };
    let changes_colors =
      sliders.mixer.is_some() || sliders.vibrance != 0.0 || sliders.saturation != 0.0;
    changes_colors.then_some(Self::Color(sliders))
  }
}

impl ColorSliders {
  fn apply(&self, colors: &mut [Oklab]) {
    if let Some(mixer) = &self.mixer {
      mixer.apply(colors);
    }
    if self.vibrance != 0.0 {
      for color in &mut *colors {
        *color = self.apply_vibrance(*color);
      }
    }
    if self.saturation != 0.0 {
      for color in colors {
        *color = change_strength(*color, self.saturation);
      }
    }
  }

  /// Changes pale colors more than strong ones, and skin less than other hues.
  fn apply_vibrance(&self, color: Oklab) -> Oklab {
    let chroma = color.chroma();
    if chroma == 0.0 {
      return color;
    }
    let paleness = 1.0 - (chroma / STRONGEST_CHROMA).min(1.0);
    let nearness_to_skin = (color.a * self.skin.a + color.b * self.skin.b) / chroma;
    let protection = SKIN_PROTECTION * smooth_step(SKIN_REACH, 1.0, nearness_to_skin);
    let most = if self.vibrance > 0.0 {
      VIBRANCE_STRENGTHENING
    } else {
      VIBRANCE_WEAKENING
    };
    let amount = self.vibrance * most * paleness * (1.0 - protection);
    change_strength(color, amount)
  }
}
