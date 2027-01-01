//! The color mixer, also called HSL: sliders for the hue, saturation and luminance of each band of
//! hues.

use super::color_changes::{change_brightness, change_strength};
use super::hue_bands::{BandValues, HueBands, HueTable, hue_clarity};
use super::oklab::Oklab;
use crate::adjustments::{HslAdjustment, HslBandAdjustment};
use crate::slider::{check_numbers, read_slider};

/// How far a hue slider at 100 turns the middle of its band, as a fraction of the way to the middle
/// of the band beside it. Not over two thirds, or hues just past the middle would be overtaken by it.
const HUE_REACH: f32 = 0.66;
/// How much of the most a color can be brightened or darkened a luminance slider at 100 does.
const LUMINANCE_STRENGTH: f32 = 0.55;

/// What the sliders do to one hue.
pub struct HueChange {
  /// Sine of the angle its hue turns by.
  pub sin: f32,
  /// Cosine of the angle its hue turns by.
  pub cos: f32,
  /// How much stronger or paler it gets, from -1 to 1.
  pub strength: f32,
  /// How much brighter or darker it gets, from -1 to 1.
  pub brightness: f32,
}

/// The color mixer's sliders, worked out for every hue.
pub struct ColorMixer {
  pub changes: HueTable<HueChange>,
}

/// Checks what can be checked without the photo.
pub fn check(hsl: &HslAdjustment) -> Result<(), String> {
  for band in bands_of(hsl).into_iter().flatten() {
    check_numbers("color", &[band.hue, band.saturation, band.luminance])?;
  }
  Ok(())
}

impl ColorMixer {
  /// `None` if all the sliders are at 0.
  pub fn new(hsl: &HslAdjustment, bands: &HueBands) -> Option<Self> {
    let read = |slider: fn(&HslBandAdjustment) -> Option<f64>| -> BandValues {
      bands_of(hsl).map(|band| read_slider(band.and_then(slider)))
    };
    let hues = read(|band| band.hue);
    let strengths = read(|band| band.saturation);
    let luminances = read(|band| band.luminance);
    if [hues, strengths, luminances] == [[0.0; 8]; 3] {
      return None;
    }

    let turns = turn_towards_neighbors(&hues, bands);
    Some(Self {
      changes: HueTable::new(|angle| {
        let (sin, cos) = bands.blend(&turns, angle).sin_cos();
        HueChange {
          sin,
          cos,
          strength: bands.blend(&strengths, angle),
          brightness: bands.blend(&luminances, angle) * LUMINANCE_STRENGTH,
        }
      }),
    })
  }

  pub fn apply(&self, colors: &mut [Oklab]) {
    for color in colors {
      *color = self.change(*color);
    }
  }

  fn change(&self, color: Oklab) -> Oklab {
    let change = self.changes.value_for(color);
    let brightness = change.brightness * hue_clarity(color.chroma());
    let turned = Oklab {
      a: color.a * change.cos - color.b * change.sin,
      b: color.a * change.sin + color.b * change.cos,
      ..color
    };
    change_brightness(change_strength(turned, change.strength), brightness)
  }
}

/// The angle each band's hue slider turns it by. Above 0 it goes towards the next band, as from red to
/// orange, and below 0 towards the one before.
fn turn_towards_neighbors(sliders: &BandValues, bands: &HueBands) -> BandValues {
  let distances = bands.distances_to_next();
  std::array::from_fn(|band| {
    let distance = if sliders[band] > 0.0 {
      distances[band]
    } else {
      distances[(band + distances.len() - 1) % distances.len()]
    };
    sliders[band] * HUE_REACH * distance
  })
}

/// The bands in the order of `HueBands`.
fn bands_of(hsl: &HslAdjustment) -> [Option<&HslBandAdjustment>; 8] {
  [
    &hsl.red,
    &hsl.orange,
    &hsl.yellow,
    &hsl.green,
    &hsl.aqua,
    &hsl.blue,
    &hsl.purple,
    &hsl.magenta,
  ]
  .map(Option::as_ref)
}
