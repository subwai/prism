//! A curve from how bright light is to how bright it should be, kept as a table.

use crate::image_rows::PIXELS_AT_ONCE;

/// Steps in the table. Values between two of them are interpolated.
pub const STEPS: usize = 4096;

/// The weakest and strongest channel of a color.
#[derive(Clone, Copy, Default)]
struct Ends {
  weakest: f32,
  strongest: f32,
  /// Where in the table they are.
  weakest_place: f32,
  strongest_place: f32,
  /// What the curve makes of them.
  new_weakest: f32,
  new_strongest: f32,
}

/// A curve kept as a table, as working it out for every pixel would be slow.
pub struct CurveTable {
  /// The brightest input the table holds. Anything brighter gives the same as this.
  pub brightest: f32,
  /// Outputs for inputs from 0 to `brightest`, spaced by their square root so that the dark tones,
  /// where the eye sees smaller differences, get more of the steps.
  pub outputs: Vec<f32>,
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

  /// Puts the colors of a row through the curve, without shifting their hues.
  ///
  /// Putting each channel through the curve on its own would shift hues: an orange highlight turns
  /// yellow when its red stops rising before its green. So the curve moves only the strongest and
  /// the weakest channel, and the middle one keeps its place between them, as in Adobe's DNG SDK.
  /// Bright colors still fade towards white, as the curve brings their channels together there.
  pub fn apply_keeping_hue(&self, row: &mut [[f32; 3]]) {
    let mut ends = [Ends::default(); PIXELS_AT_ONCE];
    for colors in row.chunks_mut(PIXELS_AT_ONCE) {
      let ends = &mut ends[..colors.len()];
      for (ends, [red, green, blue]) in ends.iter_mut().zip(&*colors) {
        ends.weakest = red.min(*green).min(*blue);
        ends.strongest = red.max(*green).max(*blue);
        ends.weakest_place = self.place_of(ends.weakest);
        ends.strongest_place = self.place_of(ends.strongest);
      }
      for ends in &mut *ends {
        ends.new_weakest = self.output_at(ends.weakest_place);
        ends.new_strongest = self.output_at(ends.strongest_place);
      }
      for (color, ends) in colors.iter_mut().zip(&*ends) {
        // In a grey, all channels are the weakest one.
        let spread = (ends.strongest - ends.weakest).max(f32::MIN_POSITIVE);
        let scale = (ends.new_strongest - ends.new_weakest) / spread;
        *color = color.map(|value| ends.new_weakest + (value - ends.weakest) * scale);
      }
    }
  }

  /// What the curve makes of one channel's light.
  pub fn output(&self, input: f32) -> f32 {
    self.output_at(self.place_of(input))
  }

  /// Where in the table an input is. The part after the point is how far it is to the next step.
  fn place_of(&self, input: f32) -> f32 {
    (input / self.brightest).clamp(0.0, 1.0).sqrt() * STEPS as f32
  }

  fn output_at(&self, place: f32) -> f32 {
    let step = (place as usize).min(STEPS - 1);
    let (below, above) = (self.outputs[step], self.outputs[step + 1]);
    below + (above - below) * (place - step as f32)
  }
}
