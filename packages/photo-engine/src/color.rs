//! Lightroom's color settings, in this order: the color mixer, vibrance and saturation, or instead of
//! them black and white; and then color grading, which tints either.
//!
//! They work on colors in the form of Oklab, which tells how bright, how strong and what hue a color
//! is, close to how people see it. So a stronger color doesn't also look brighter, and a changed hue
//! doesn't also look paler.

pub mod color_changes;
mod color_grading;
mod color_mixer;
mod gray_mixer;
mod hue_bands;
pub mod oklab;

use crate::adjustments::ColorAdjustment;
use crate::image_rows::PIXELS_AT_ONCE;
use crate::slider::{check_numbers, read_slider};
use crate::smooth_step::smooth_step;
use color_changes::{STRONGEST_CHROMA, change_strength};
use color_grading::ColorGrading;
use color_mixer::ColorMixer;
use gray_mixer::GrayMixer;
use hue_bands::HueBands;
use oklab::{Oklab, OklabConversion};

/// How much vibrance at 100 strengthens the palest colors, where saturation at 100 is 1. At -100 it
/// weakens them as much, and so leaves them some color.
const VIBRANCE_STRENGTH: f32 = 0.8;
/// The hue of skin of any shade, on Lightroom's color wheel, in degrees.
const SKIN_HUE: f32 = 30.0;
/// How near a hue must be to that of skin to be protected at all, as the cosine of the angle between
/// them. This is about 45 degrees.
const SKIN_REACH: f32 = 0.7;
/// How much less vibrance changes skin than other colors.
const SKIN_PROTECTION: f32 = 0.6;

const BLACK: Oklab = Oklab {
  lightness: 0.0,
  a: 0.0,
  b: 0.0,
};

/// What to do with the colors of a photo before they are graded.
enum Treatment {
  /// Keep them, but change them by the sliders for color.
  Color(ColorSliders),
  /// Turn them to grey.
  BlackAndWhite(GrayMixer),
}

struct ColorSliders {
  /// `None` when all its sliders are at 0.
  mixer: Option<ColorMixer>,
  /// From -1 to 1.
  vibrance: f32,
  /// From -1 to 1.
  saturation: f32,
  /// The hue of skin, as a color of strength 1.
  skin: Oklab,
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

/// The color settings, made ready for any photo.
pub struct ColorChange {
  conversion: OklabConversion,
  /// `None` when it leaves the colors as they are.
  treatment: Option<Treatment>,
  /// `None` when it tints nothing.
  grading: Option<ColorGrading>,
}

impl ColorChange {
  /// `None` if all settings are at 0 or left out.
  pub fn new(color: &ColorAdjustment) -> Option<Self> {
    let conversion = OklabConversion::new();
    let treatment = Treatment::new(color, &conversion);
    let grading = color
      .color_grading
      .as_ref()
      .and_then(|grading| ColorGrading::new(grading, &conversion));
    (treatment.is_some() || grading.is_some()).then_some(Self {
      conversion,
      treatment,
      grading,
    })
  }

  /// Applies the settings to the colors of a row.
  pub fn apply_to_row(&self, row: &mut [[f32; 3]]) {
    let mut colors = [BLACK; PIXELS_AT_ONCE];
    for pixels in row.chunks_mut(PIXELS_AT_ONCE) {
      let colors = &mut colors[..pixels.len()];
      for (color, pixel) in colors.iter_mut().zip(&*pixels) {
        *color = self.conversion.to_oklab(*pixel);
      }
      match &self.treatment {
        Some(Treatment::Color(sliders)) => sliders.apply(colors),
        Some(Treatment::BlackAndWhite(mixer)) => mixer.turn_to_grey(colors, pixels),
        None => {}
      }
      if let Some(grading) = &self.grading {
        grading.apply(colors);
      }
      for (pixel, color) in pixels.iter_mut().zip(&*colors) {
        *pixel = self.conversion.to_light(*color);
      }
    }
  }
}

impl Treatment {
  /// `None` if the settings leave the colors as they are.
  fn new(color: &ColorAdjustment, conversion: &OklabConversion) -> Option<Self> {
    let bands = HueBands::new(conversion);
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
    let amount = self.vibrance * VIBRANCE_STRENGTH * paleness * (1.0 - protection);
    change_strength(color, amount)
  }
}
