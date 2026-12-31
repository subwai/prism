//! Lightroom's basic tone sliders: exposure, highlights, shadows, whites, blacks and contrast.
//!
//! Exposure multiplies the light. Highlights and shadows then change the brightness of whole areas
//! and leave the detail inside them alone. Last, one curve fits what is now brighter than white back
//! in, and moves the whites, the blacks and the contrast. No setting can make a darker area come out
//! brighter than a lighter one.

use crate::LinearImage;
use crate::adjustments::ToneAdjustment;
use crate::brightness_stops::measure_stops;
use crate::curve_table::CurveTable;
use crate::guided_filter::GuidedFilter;
use crate::image_rows::{row_at, rows_mut};
use crate::slider::{check_numbers, read_slider};
use crate::smooth_step::smooth_step;

/// The furthest Lightroom's exposure goes, in stops either way.
const MAX_EXPOSURE: f64 = 5.0;

/// How many stops shadows at 100 brightens the darkest areas.
const SHADOWS_STOPS: f32 = 1.5;
/// How many stops highlights at -100 darkens the areas it changes most.
const HIGHLIGHTS_STOPS: f32 = 0.9;
/// How much of that reaches an area that is pure white, so a blown-out sky doesn't turn grey.
const HIGHLIGHTS_AT_WHITE: f32 = 0.3;
/// Differences in brightness well below this many stops are detail, and ones above it are edges.
const DETAIL_STOPS: f32 = 0.4;

/// Up to this much light, brightening is exact. Above it, highlights start to be compressed.
const SHOULDER_START: f32 = 0.5;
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
struct Sliders {
  exposure: f32,
  contrast: f32,
  highlights: f32,
  shadows: f32,
  whites: f32,
  blacks: f32,
}

impl Sliders {
  fn new(tone: &ToneAdjustment) -> Self {
    let exposure = tone.exposure.unwrap_or(0.0);
    Self {
      exposure: exposure.clamp(-MAX_EXPOSURE, MAX_EXPOSURE) as f32,
      contrast: read_slider(tone.contrast),
      highlights: read_slider(tone.highlights),
      shadows: read_slider(tone.shadows),
      whites: read_slider(tone.whites),
      blacks: read_slider(tone.blacks),
    }
  }

  /// How bright, in stops, white became when exposure raised it. Lowering exposure leaves it at 0.
  fn white_stops(&self) -> f32 {
    self.exposure.max(0.0)
  }
}

/// Checks what can be checked without the photo.
pub fn check_tone(tone: &ToneAdjustment) -> Result<(), String> {
  check_numbers("tone", &tone_values(tone))
}

/// Applies the tone sliders to `image`. With all of them at 0 or left out, nothing changes.
pub fn apply_tone(image: &mut LinearImage, tone: &ToneAdjustment) {
  if let Some(change) = ToneChange::new(image, tone) {
    for (y, row) in rows_mut(image).enumerate() {
      change.apply_to_row(y, row);
    }
  }
}

/// The tone sliders, made ready for one photo.
pub struct ToneChange {
  sliders: Sliders,
  /// How much light exposure leaves of each unit of light.
  exposure_gain: f32,
  /// The photo's areas, before exposure. `None` when highlights and shadows are at 0.
  areas: Option<GuidedFilter>,
  /// The curve that ends the step.
  curve: CurveTable,
}

impl ToneChange {
  /// Finds the areas of `image`, which isn't changed yet. `None` if all sliders are at 0 or left out.
  pub fn new(image: &LinearImage, tone: &ToneAdjustment) -> Option<Self> {
    if tone_values(tone)
      .iter()
      .flatten()
      .all(|value| *value == 0.0)
    {
      return None;
    }
    let sliders = Sliders::new(tone);
    let areas = (sliders.highlights != 0.0 || sliders.shadows != 0.0).then(|| {
      let (width, height) = (image.width() as usize, image.height() as usize);
      GuidedFilter::fit(width, height, DETAIL_STOPS, |y, stops| {
        measure_stops(row_at(image, y), stops);
      })
    });
    Some(Self {
      exposure_gain: sliders.exposure.exp2(),
      areas,
      curve: tone_curve_for(&sliders),
      sliders,
    })
  }

  /// Applies the sliders to `row`, which is row `y` of the photo.
  pub fn apply_to_row(&self, y: usize, row: &mut [[f32; 3]]) {
    if let Some(areas) = &self.areas {
      self.apply_highlights_and_shadows(areas, y, row);
    }
    for color in row {
      let exposed = color.map(|value| value * self.exposure_gain);
      *color = self.curve.output_keeping_hue(exposed);
    }
  }

  /// Brightens or darkens each pixel by how bright the area around it is. The guided filter finds
  /// that area without crossing edges, so a dark tree against the sky gets no halo.
  fn apply_highlights_and_shadows(&self, areas: &GuidedFilter, y: usize, row: &mut [[f32; 3]]) {
    let mut stops = vec![0.0; row.len()];
    measure_stops(row, &mut stops);
    areas.smooth_row(y, &mut stops);
    for (color, area_stops) in row.iter_mut().zip(&stops) {
      // The sliders go by how bright an area is once exposure has changed it.
      let gain = stops_to_add(area_stops + self.sliders.exposure, &self.sliders).exp2();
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
  let in_shadows = 1.0 - smooth_step(-6.5, -0.5, area_stops);
  // Measured from the brightest an area can be, so detail that exposure pushed over white comes back.
  let below_white = area_stops - sliders.white_stops();
  let in_highlights = smooth_step(-5.0, -1.5, below_white)
    * (1.0 - (1.0 - HIGHLIGHTS_AT_WHITE) * smooth_step(-1.5, 0.0, below_white));
  sliders.shadows * SHADOWS_STOPS * in_shadows
    + sliders.highlights * HIGHLIGHTS_STOPS * in_highlights
}

/// The curve that ends the tone step, from linear light of any brightness to at most white.
fn tone_curve_for(sliders: &Sliders) -> CurveTable {
  let raised_by_highlights = sliders.highlights.max(0.0) * HIGHLIGHTS_STOPS * HIGHLIGHTS_AT_WHITE;
  let brightest = (sliders.white_stops() + raised_by_highlights).exp2();
  CurveTable::new(brightest, |light| {
    let mut tone = compress_highlights(light, brightest).powf(1.0 / PERCEPTUAL_POWER);
    tone = move_whites(tone, sliders.whites);
    tone = move_blacks(tone, sliders.blacks);
    tone = change_contrast(tone, sliders.contrast);
    tone.max(0.0).powf(PERCEPTUAL_POWER)
  })
}

/// Fits light from 0 to `brightest` in 0 to 1. The darker half stays exactly as it is, and the rest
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
