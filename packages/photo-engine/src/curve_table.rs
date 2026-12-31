//! A curve from how bright light is to how bright it should be, kept as a table.

use crate::LinearImage;

/// Steps in the table. Values between two of them are interpolated.
const STEPS: usize = 4096;

/// A curve kept as a table, as working it out for every pixel would be slow.
pub struct CurveTable {
  /// The brightest input the table holds. Anything brighter gives the same as this.
  brightest: f32,
  /// Outputs for inputs from 0 to `brightest`, spaced by their square root so that the dark tones,
  /// where the eye sees smaller differences, get more of the steps.
  outputs: Vec<f32>,
}

impl CurveTable {
  /// Tabulates `curve`, which takes and gives linear light.
  pub fn new(brightest: f32, curve: impl Fn(f32) -> f32) -> Self {
    let outputs = (0..=STEPS)
      .map(|step| {
        let root = step as f32 / STEPS as f32;
        curve(root * root * brightest)
      })
      .collect();
    Self { brightest, outputs }
  }

  /// Applies the curve to every pixel without shifting its hue.
  pub fn apply_keeping_hue(&self, image: &mut LinearImage) {
    for pixel in image.pixels_mut() {
      pixel.0 = self.output_keeping_hue(pixel.0);
    }
  }

  /// What the curve makes of one color, without shifting its hue.
  ///
  /// Putting each channel through the curve on its own would shift hues: an orange highlight turns
  /// yellow when its red stops rising before its green. So the curve moves only the strongest and
  /// the weakest channel, and the middle one keeps its place between them, as in Adobe's DNG SDK.
  /// Bright colors still fade towards white, as the curve brings their channels together there.
  pub fn output_keeping_hue(&self, color: [f32; 3]) -> [f32; 3] {
    let [red, green, blue] = color;
    let strongest = red.max(green).max(blue);
    let weakest = red.min(green).min(blue);
    let new_strongest = self.output(strongest);
    if strongest == weakest {
      return [new_strongest; 3];
    }
    let new_weakest = self.output(weakest);
    let scale = (new_strongest - new_weakest) / (strongest - weakest);
    color.map(|value| new_weakest + (value - weakest) * scale)
  }

  /// Applies the curve to one channel: 0 for red, 1 for green and 2 for blue. This shifts hues, which
  /// is what a curve for one color is for.
  pub fn apply_to_channel(&self, image: &mut LinearImage, channel: usize) {
    for pixel in image.pixels_mut() {
      pixel.0[channel] = self.output(pixel.0[channel]);
    }
  }

  fn output(&self, input: f32) -> f32 {
    let place = (input / self.brightest).clamp(0.0, 1.0).sqrt() * STEPS as f32;
    let step = (place as usize).min(STEPS - 1);
    let (below, above) = (self.outputs[step], self.outputs[step + 1]);
    below + (above - below) * (place - step as f32)
  }
}
