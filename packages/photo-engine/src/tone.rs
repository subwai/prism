//! Lightroom's basic tone sliders: exposure, highlights, shadows, whites, blacks and contrast.
//!
//! Exposure multiplies the light. Highlights and shadows then change the brightness of whole areas
//! and leave the detail inside them alone. Last, one curve fits what is now brighter than white back
//! in, and moves the whites, the blacks and the contrast. No setting can make a darker area come out
//! brighter than a lighter one.
//!
//! Brightness is measured in stops here, as photographers do: each is a doubling of the light, and 0
//! is white. Middle grey is at about -2.5.

mod guided_filter;
mod tone_curve;

use crate::working_space::luminance;
use crate::{LinearImage, ToneAdjustment};
use guided_filter::GuidedFilter;
use tone_curve::ToneCurve;

/// The furthest Lightroom's exposure goes, in stops either way.
const MAX_EXPOSURE: f64 = 5.0;
/// The furthest the other sliders go either way.
const MAX_SLIDER: f64 = 100.0;

/// How many stops shadows at 100 brightens the darkest areas.
const SHADOWS_STOPS: f32 = 1.5;
/// How many stops highlights at -100 darkens the areas it changes most.
const HIGHLIGHTS_STOPS: f32 = 0.9;
/// How much of that reaches an area that is pure white, so a blown-out sky doesn't turn grey.
const HIGHLIGHTS_AT_WHITE: f32 = 0.3;
/// Differences in brightness well below this many stops are detail, and ones above it are edges.
const DETAIL_STOPS: f32 = 0.4;
/// Everything darker counts as this dark, as black itself is endlessly many stops down.
const DARKEST_STOPS: f32 = -12.0;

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
    let limit = |value: Option<f64>, max: f64| value.unwrap_or(0.0).clamp(-max, max);
    let from_slider = |value| (limit(value, MAX_SLIDER) / MAX_SLIDER) as f32;
    Self {
      exposure: limit(tone.exposure, MAX_EXPOSURE) as f32,
      contrast: from_slider(tone.contrast),
      highlights: from_slider(tone.highlights),
      shadows: from_slider(tone.shadows),
      whites: from_slider(tone.whites),
      blacks: from_slider(tone.blacks),
    }
  }

  /// How bright, in stops, white became when exposure raised it. Lowering exposure leaves it at 0.
  fn white_stops(&self) -> f32 {
    self.exposure.max(0.0)
  }
}

/// Checks what can be checked without the photo.
pub fn check_tone(tone: &ToneAdjustment) -> Result<(), String> {
  let is_number = |value: &f64| value.is_finite();
  if tone_values(tone).iter().flatten().all(is_number) {
    Ok(())
  } else {
    Err("The tone settings must be numbers.".into())
  }
}

/// Applies the tone sliders to `image`. With all of them at 0 or left out, nothing changes.
pub fn apply_tone(image: &mut LinearImage, tone: &ToneAdjustment) {
  if tone_values(tone)
    .iter()
    .flatten()
    .all(|value| *value == 0.0)
  {
    return;
  }
  let sliders = Sliders::new(tone);
  if sliders.exposure != 0.0 {
    let gain = sliders.exposure.exp2();
    image.iter_mut().for_each(|value| *value *= gain);
  }
  if sliders.highlights != 0.0 || sliders.shadows != 0.0 {
    apply_highlights_and_shadows(image, &sliders);
  }
  tone_curve_for(&sliders).apply(image);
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

/// Brightens or darkens each pixel by how bright the area around it is. The guided filter finds that
/// area without crossing edges, so a dark tree against the sky gets no halo.
fn apply_highlights_and_shadows(image: &mut LinearImage, sliders: &Sliders) {
  let (width, height) = (image.width() as usize, image.height() as usize);
  let row_length = width * 3;
  let areas = GuidedFilter::fit(width, height, DETAIL_STOPS, |y, stops| {
    measure_stops(&image.as_raw()[y * row_length..][..row_length], stops);
  });

  let mut stops = vec![0.0; width];
  for (y, row) in image.chunks_exact_mut(row_length).enumerate() {
    measure_stops(row, &mut stops);
    areas.smooth_row(y, &mut stops);
    for (color, area_stops) in row.as_chunks_mut::<3>().0.iter_mut().zip(&stops) {
      let gain = stops_to_add(*area_stops, sliders).exp2();
      color.iter_mut().for_each(|value| *value *= gain);
    }
  }
}

/// Writes how bright each pixel of a row is, in stops.
fn measure_stops(row: &[f32], stops: &mut [f32]) {
  for (color, stops) in row.as_chunks::<3>().0.iter().zip(stops) {
    *stops = luminance(*color).log2().max(DARKEST_STOPS);
  }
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

/// Rises smoothly from 0 at `start` to 1 at `end`, and stays level outside them.
fn smooth_step(start: f32, end: f32, value: f32) -> f32 {
  let t = ((value - start) / (end - start)).clamp(0.0, 1.0);
  t * t * (3.0 - 2.0 * t)
}

/// The curve that ends the tone step, from linear light of any brightness to at most white.
fn tone_curve_for(sliders: &Sliders) -> ToneCurve {
  let raised_by_highlights = sliders.highlights.max(0.0) * HIGHLIGHTS_STOPS * HIGHLIGHTS_AT_WHITE;
  let brightest = (sliders.white_stops() + raised_by_highlights).exp2();
  ToneCurve::new(brightest, |light| {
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
