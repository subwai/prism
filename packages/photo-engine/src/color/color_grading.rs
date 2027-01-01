//! Color grading: a tint for the shadows, one for the midtones and one for the highlights. Split
//! toning, its older form, is the same without the midtones.
//!
//! It goes by how bright a tone is after the vignette, so a sky the vignette darkens gets the tint of
//! the midtones or shadows.

use super::color_changes::change_brightness;
use super::oklab::{Oklab, OklabConversion};
use crate::adjustments::ColorGradingAdjustment;
use crate::slider::{check_numbers, read_one_way_slider, read_slider};
use crate::smooth_step::smooth_step;

/// How strong, as Oklab measures it, a tint at 100 is in the middle tones.
const TINT_CHROMA: f32 = 0.095;
/// How much of the most a color can be brightened or darkened a luminance slider at 100 does.
const LUMINANCE_STRENGTH: f32 = 0.35;

/// The lightness where the shadows give way to the midtones, and those to the highlights.
const RANGE_ENDS: (f32, f32) = (0.48, 0.76);
/// How far balance at 100 moves both down, which makes more of the photo highlights.
const BALANCE_SHIFT: f32 = 0.3;
/// How far to each side of its end a range fades out, with blending at 0 and at 100.
const FADES: (f32, f32) = (0.1, 0.4);
/// Where blending is when the photo doesn't say.
const DEFAULT_BLENDING: f64 = 50.0;

/// What the sliders do to one range of tones.
pub struct Grade {
  /// What a full tint adds to a color's `a`.
  pub tint_a: f32,
  /// What a full tint adds to a color's `b`.
  pub tint_b: f32,
  /// How much brighter or darker the range gets, from -1 to 1.
  pub brightness: f32,
}

/// Color grading, made ready for any photo.
pub struct ColorGrading {
  conversion: OklabConversion,
  pub shadows: Grade,
  pub midtones: Grade,
  pub highlights: Grade,
  /// The lightness where the shadows are half faded out.
  pub shadows_end: f32,
  /// The lightness where the highlights are half faded in.
  pub highlights_start: f32,
  /// How far to each side of those the ranges fade.
  pub fade: f32,
}

/// Checks what can be checked without the photo.
pub fn check(grading: &ColorGradingAdjustment) -> Result<(), String> {
  let values = [
    grading.shadow_hue,
    grading.shadow_sat,
    grading.shadow_lum,
    grading.midtone_hue,
    grading.midtone_sat,
    grading.midtone_lum,
    grading.highlight_hue,
    grading.highlight_sat,
    grading.highlight_lum,
    grading.balance,
    grading.blending,
  ];
  check_numbers("color", &values)
}

impl ColorGrading {
  /// `None` if the settings neither tint nor brighten anything.
  pub fn new(grading: &ColorGradingAdjustment) -> Option<Self> {
    let conversion = OklabConversion::new();
    let grade = |hue: Option<f64>, saturation: Option<f64>, luminance: Option<f64>| {
      let hue = conversion.wheel_hue(hue.unwrap_or(0.0) as f32);
      let chroma = read_one_way_slider(saturation, 0.0) * TINT_CHROMA;
      Grade {
        tint_a: hue.a * chroma,
        tint_b: hue.b * chroma,
        brightness: read_slider(luminance) * LUMINANCE_STRENGTH,
      }
    };
    let shift = read_slider(grading.balance) * BALANCE_SHIFT;
    let blending = read_one_way_slider(grading.blending, DEFAULT_BLENDING);
    let color_grading = Self {
      shadows: grade(grading.shadow_hue, grading.shadow_sat, grading.shadow_lum),
      midtones: grade(
        grading.midtone_hue,
        grading.midtone_sat,
        grading.midtone_lum,
      ),
      highlights: grade(
        grading.highlight_hue,
        grading.highlight_sat,
        grading.highlight_lum,
      ),
      shadows_end: RANGE_ENDS.0 - shift,
      highlights_start: RANGE_ENDS.1 - shift,
      fade: FADES.0 + (FADES.1 - FADES.0) * blending,
      conversion,
    };
    let changes_colors = color_grading
      .ranges()
      .iter()
      .any(|grade| grade.tint_a != 0.0 || grade.tint_b != 0.0 || grade.brightness != 0.0);
    changes_colors.then_some(color_grading)
  }

  pub fn apply_to_row(&self, row: &mut [[f32; 3]]) {
    self.conversion.change_row(row, |colors, _| {
      for color in colors {
        *color = self.grade(*color);
      }
    });
  }

  fn grade(&self, color: Oklab) -> Oklab {
    let lightness = color.lightness.clamp(0.0, 1.0);
    // Black and white can't hold a color, so a tint is strongest in the middle and gone at the ends.
    let tint_strength = 4.0 * lightness * (1.0 - lightness);
    let mut brightness = 0.0;
    let mut tinted = color;
    for (grade, share) in self.ranges().into_iter().zip(self.shares(lightness)) {
      tinted.a += grade.tint_a * share * tint_strength;
      tinted.b += grade.tint_b * share * tint_strength;
      brightness += grade.brightness * share;
    }
    change_brightness(tinted, brightness)
  }

  fn ranges(&self) -> [&Grade; 3] {
    [&self.shadows, &self.midtones, &self.highlights]
  }

  /// How much a tone belongs to the shadows, the midtones and the highlights. Together that is 1.
  fn shares(&self, lightness: f32) -> [f32; 3] {
    let fade_in = |middle: f32| smooth_step(middle - self.fade, middle + self.fade, lightness);
    let shadows = 1.0 - fade_in(self.shadows_end);
    let highlights = fade_in(self.highlights_start);
    [shadows, 1.0 - shadows - highlights, highlights]
  }
}
