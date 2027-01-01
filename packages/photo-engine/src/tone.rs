//! Lightroom's basic tone sliders: exposure, highlights, shadows, whites, blacks and contrast.
//!
//! Exposure multiplies the light of the scene. Highlights and shadows then change the brightness of
//! whole areas and leave the detail inside them alone. Last, one curve fits what is now brighter than
//! white back in, turns the scene's light into that of a finished photo, and moves its whites, blacks
//! and contrast. No setting can make a darker area come out brighter than a lighter one.

use crate::adjustments::ToneAdjustment;
use crate::brightness_stops::{StopsRoom, measure_stops};
use crate::curve_table::CurveTable;
use crate::fast_math::fast_exp2;
use crate::guided_filter::{GuidedFilter, WindowMeans};
use crate::scene_light::finish_light;
use crate::slider::{check_numbers, read_slider};
use crate::smooth_step::smooth_step;

/// The furthest Lightroom's exposure goes, in stops either way.
const MAX_EXPOSURE: f64 = 5.0;

/// How many stops shadows at 100 brightens the darkest areas.
pub const SHADOWS_STOPS: f32 = 1.6;
/// Between these many stops of the scene's light, shadows fades out from the darkest areas.
pub const SHADOWS_RANGE: (f32, f32) = (-8.5, -2.0);
/// How many stops highlights at -100 darkens the areas it changes most.
pub const HIGHLIGHTS_STOPS: f32 = 0.55;
/// And between these, highlights fades in.
pub const HIGHLIGHTS_RANGE: (f32, f32) = (-3.5, -2.0);
/// How much of that reaches an area that is pure white, so a blown-out sky doesn't turn grey.
pub const HIGHLIGHTS_AT_WHITE: f32 = 0.3;
/// Differences in brightness well below this many stops are detail, and ones above it are edges.
pub const DETAIL_STOPS: f32 = 0.4;

/// Up to this much of the scene's light, brightening is exact. Above it, highlights start to be
/// compressed.
const SHOULDER_START: f32 = 0.7;
/// Turns light into a scale where equal steps look equal, on which whites, blacks and contrast work.
const PERCEPTUAL_POWER: f32 = 2.2;
/// Where middle grey, 18% of white's light, lies on that scale. Contrast turns around it.
const MIDDLE_GREY: f32 = 0.459;
/// How far whites at -100 lowers white, and blacks at 100 raises black, on that scale.
const ENDPOINT_SHIFT: f32 = 0.12;
/// How strongly whites at 100 and blacks at -100 pull tones to their end. Under 1, so tones that
/// were apart stay apart.
const ENDPOINT_PULL: f32 = 0.8;
/// How strong contrast at 100 is. Middle grey's slope is then 1.4, and the curve never falls.
const CONTRAST_STRENGTH: f32 = 1.6;

/// The sliders with nothing left out: exposure in stops, and the others from -1 to 1.
pub struct Sliders {
  pub exposure: f32,
  contrast: f32,
  pub highlights: f32,
  pub shadows: f32,
  whites: f32,
  blacks: f32,
}

impl Sliders {
  /// `baseline_exposure` is how many stops to brighten the photo before its own exposure counts.
  fn new(tone: Option<&ToneAdjustment>, baseline_exposure: f32) -> Self {
    let read = |slider: fn(&ToneAdjustment) -> Option<f64>| tone.and_then(slider);
    let exposure = read(|tone| tone.exposure).unwrap_or(0.0);
    Self {
      exposure: exposure.clamp(-MAX_EXPOSURE, MAX_EXPOSURE) as f32 + baseline_exposure,
      contrast: read_slider(read(|tone| tone.contrast)),
      highlights: read_slider(read(|tone| tone.highlights)),
      shadows: read_slider(read(|tone| tone.shadows)),
      whites: read_slider(read(|tone| tone.whites)),
      blacks: read_slider(read(|tone| tone.blacks)),
    }
  }

  /// How bright, in stops, white became when exposure raised it. Lowering exposure leaves it at 0.
  pub fn white_stops(&self) -> f32 {
    self.exposure.max(0.0)
  }
}

/// Checks what can be checked without the photo.
pub fn check_tone(tone: &ToneAdjustment) -> Result<(), String> {
  check_numbers("tone", &tone_values(tone))
}

/// Whether any of the sliders isn't at 0.
pub fn changes_tone(tone: &ToneAdjustment) -> bool {
  tone_values(tone)
    .iter()
    .flatten()
    .any(|value| *value != 0.0)
}

/// The tone sliders, made ready for any photo. They take the light of the scene, and leave that of a
/// finished photo.
pub struct ToneChange {
  pub sliders: Sliders,
  /// How much light exposure leaves of each unit of light.
  pub exposure_gain: f32,
  /// The curve that ends the step.
  pub curve: CurveTable,
}

impl ToneChange {
  /// Without a `tone`, every slider is at 0. `baseline_exposure` is how many stops the photo is
  /// brightened by before its own exposure counts.
  pub fn new(tone: Option<&ToneAdjustment>, baseline_exposure: f32) -> Self {
    let sliders = Sliders::new(tone, baseline_exposure);
    Self {
      exposure_gain: sliders.exposure.exp2(),
      curve: tone_curve_for(&sliders),
      sliders,
    }
  }

  /// Whether a slider goes by areas, which only highlights and shadows do.
  pub fn uses_areas(&self) -> bool {
    self.sliders.highlights != 0.0 || self.sliders.shadows != 0.0
  }

  /// Finds the areas of a photo that `brightness` was measured in, before these sliders change it.
  pub fn find_areas(&self, brightness: &WindowMeans) -> GuidedFilter {
    GuidedFilter::fit(brightness, DETAIL_STOPS)
  }

  /// Applies the sliders to `row`, a row or part of one in the photo `areas` were found in, whose first
  /// pixel is at `start`, across and down.
  pub fn apply_to_row(
    &self,
    start: (usize, usize),
    row: &mut [[f32; 3]],
    areas: Option<&GuidedFilter>,
    room: &mut StopsRoom,
  ) {
    if let Some(areas) = areas {
      let stops = &mut room.areas[..row.len()];
      self.apply_highlights_and_shadows(areas, start, row, stops);
    }
    for color in &mut *row {
      *color = color.map(|value| value * self.exposure_gain);
    }
    self.curve.apply_keeping_hue(row);
  }

  /// Brightens or darkens each pixel by how bright the area around it is. The guided filter finds
  /// that area without crossing edges, so a dark tree against the sky gets no halo.
  fn apply_highlights_and_shadows(
    &self,
    areas: &GuidedFilter,
    start: (usize, usize),
    row: &mut [[f32; 3]],
    stops: &mut [f32],
  ) {
    measure_stops(row, stops);
    areas.smooth_row(start, stops);
    for (color, area_stops) in row.iter_mut().zip(&*stops) {
      // The sliders go by how bright an area is once exposure has changed it.
      let gain = fast_exp2(stops_to_add(
        area_stops + self.sliders.exposure,
        &self.sliders,
      ));
      *color = color.map(|value| value * gain);
    }
  }
}

fn tone_values(tone: &ToneAdjustment) -> [Option<f64>; 6] {
  [
    tone.exposure,
    tone.contrast,
    tone.highlights,
    tone.shadows,
    tone.whites,
    tone.blacks,
  ]
}

/// How many stops highlights and shadows add to an area.
///
/// Each is spread over a wide range of tones, so that even both at their strongest take back less
/// than one stop for every stop an area is brighter. More would swap light and dark areas.
fn stops_to_add(area_stops: f32, sliders: &Sliders) -> f32 {
  let in_shadows = 1.0 - smooth_step(SHADOWS_RANGE.0, SHADOWS_RANGE.1, area_stops);
  // White is the brightest an area can be, so detail that exposure pushed over white comes back.
  let below_white = area_stops - sliders.white_stops();
  let in_highlights = smooth_step(HIGHLIGHTS_RANGE.0, HIGHLIGHTS_RANGE.1, area_stops)
    * (1.0 - (1.0 - HIGHLIGHTS_AT_WHITE) * smooth_step(-1.0, 0.0, below_white));
  sliders.shadows * SHADOWS_STOPS * in_shadows
    + sliders.highlights * HIGHLIGHTS_STOPS * in_highlights
}

/// The curve that ends the tone step, from the scene's light, of any brightness, to that of a finished
/// photo, which is at most white.
fn tone_curve_for(sliders: &Sliders) -> CurveTable {
  let raised_by_highlights = sliders.highlights.max(0.0) * HIGHLIGHTS_STOPS * HIGHLIGHTS_AT_WHITE;
  let brightest = (sliders.white_stops() + raised_by_highlights).exp2();
  CurveTable::new(brightest, |light| {
    let finished = finish_light(compress_highlights(light, brightest));
    let mut tone = finished.powf(1.0 / PERCEPTUAL_POWER);
    tone = move_whites(tone, sliders.whites);
    tone = move_blacks(tone, sliders.blacks);
    tone = change_contrast(tone, sliders.contrast);
    tone.max(0.0).powf(PERCEPTUAL_POWER)
  })
}

/// Fits light from 0 to `brightest` in 0 to 1. The darker part stays exactly as it is, and the rest
/// bends over smoothly to reach white just at `brightest`, like the shoulder of a film's curve.
fn compress_highlights(light: f32, brightest: f32) -> f32 {
  if light <= SHOULDER_START {
    return light;
  }
  let room = 1.0 - SHOULDER_START;
  let above = (light - SHOULDER_START) / room;
  let most_above = (brightest - SHOULDER_START) / room;
  SHOULDER_START + room * above / (1.0 + above * (most_above - 1.0) / most_above)
}

/// Moves the bright tones by `amount`, from -1 to 1. Darkening lowers white itself, and brightening
/// pulls the tones below it up to it.
fn move_whites(tone: f32, amount: f32) -> f32 {
  let cubed = tone * tone * tone;
  if amount < 0.0 {
    tone + amount * ENDPOINT_SHIFT * cubed
  } else {
    tone + amount * ENDPOINT_PULL * cubed * (1.0 - tone)
  }
}

/// Moves the dark tones: the same as the bright ones, seen from the other end.
fn move_blacks(tone: f32, amount: f32) -> f32 {
  1.0 - move_whites(1.0 - tone, -amount)
}

/// Bends tones away from middle grey, or towards it, in an S. Black, middle grey and white stay.
fn change_contrast(tone: f32, amount: f32) -> f32 {
  tone + amount * CONTRAST_STRENGTH * (tone - MIDDLE_GREY) * tone * (1.0 - tone)
}
