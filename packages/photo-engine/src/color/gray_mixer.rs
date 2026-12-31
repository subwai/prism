//! Black and white, with a slider for how bright each band of hues becomes. With a red apple among
//! green leaves, as bright as each other, the sliders tell them apart.

use super::color_changes::change_brightness;
use super::hue_bands::{HueBands, HueTable, hue_clarity};
use super::oklab::Oklab;
use crate::adjustments::GrayMixerAdjustment;
use crate::slider::{check_numbers, read_slider};
use crate::working_space::luminance;

/// The mixer's sliders, worked out for every hue.
pub struct GrayMixer {
  /// How much brighter or darker each hue gets, from -1 to 1.
  brightness: HueTable<f32>,
}

/// Checks what can be checked without the photo.
pub fn check(mixer: &GrayMixerAdjustment) -> Result<(), String> {
  check_numbers("color", &bands_of(mixer))
}

impl GrayMixer {
  /// Without a `mixer`, every slider is at 0.
  pub fn new(mixer: Option<&GrayMixerAdjustment>, bands: &HueBands) -> Self {
    let sliders = mixer.map_or([None; 8], bands_of).map(read_slider);
    Self {
      brightness: HueTable::new(|angle| bands.blend(&sliders, angle)),
    }
  }

  /// The grey a color turns into. `light` is the same color as a pixel, which tells its luminance.
  pub fn to_grey(&self, color: Oklab, light: [f32; 3]) -> Oklab {
    let grey = Oklab {
      // The lightness of a grey is the cube root of its light.
      lightness: luminance(light).cbrt(),
      a: 0.0,
      b: 0.0,
    };
    let brightness = self.brightness.value_for(color) * hue_clarity(color.chroma());
    change_brightness(grey, brightness)
  }
}

/// The sliders in the order of `HueBands`.
fn bands_of(mixer: &GrayMixerAdjustment) -> [Option<f64>; 8] {
  [
    mixer.red,
    mixer.orange,
    mixer.yellow,
    mixer.green,
    mixer.aqua,
    mixer.blue,
    mixer.purple,
    mixer.magenta,
  ]
}
