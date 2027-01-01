//! Lightroom's post-crop vignette: darkens or brightens a photo towards its corners.
//!
//! A dark one takes away light of the scene, as a lens does, so bright tones lose less than dark ones
//! in the finished photo.

use crate::adjustments::VignetteAdjustment;
use crate::fast_math::fast_exp2;
use crate::image_rows::PIXELS_AT_ONCE;
use crate::scene_light::{finish_scene_light, restore_scene_light};
use crate::slider::{check_numbers, read_one_way_slider, read_slider};
use crate::smooth_step::smooth_step;

/// How many stops amount at -100 darkens the corners, in the light of the scene.
pub const DARKENING_STOPS: f32 = 4.0;
/// Turns the amount into how much of the way to white the light goes. Over 1, as light that is halfway
/// between black and white looks much brighter than halfway.
pub const BRIGHTENING_POWER: f32 = 2.2;

/// Where the midpoint and feather are when the photo doesn't say.
const DEFAULT_MIDPOINT: f64 = 50.0;
const DEFAULT_FEATHER: f64 = 50.0;
/// Where the vignette is at half its strength, with midpoint at 0 and at 100. The photo's center is 0
/// and its corners are 1.
const HALFWAY: (f32, f32) = (0.4, 1.0);
/// How far to each side of that it fades, with feather at 0 and at 100. Never 0, which would leave a
/// jagged edge.
const FADES: (f32, f32) = (0.01, 0.6);
/// How square the shape is at roundness -100. An ellipse is 2, and more is squarer.
const SQUAREST_POWER: f32 = 8.0;
/// How bright a pixel must be, by its strongest channel, for highlights to start sparing it, and to
/// be spared fully with highlights at 100.
pub const SPARED_HIGHLIGHTS: (f32, f32) = (0.6, 1.0);

/// The shape of the vignette on a photo: how far out each of its pixels is.
pub struct Shape {
  /// Half the photo's width, in pixels.
  pub center_x: f32,
  /// Half its height, in pixels.
  pub center_y: f32,
  /// How wide the shape is.
  pub radius_x: f32,
  /// How tall the shape is.
  pub radius_y: f32,
  /// 2 for an ellipse, and more for a rectangle with round corners.
  pub power: f32,
  /// How far out the photo's corners are, by the radii alone.
  pub corner: f32,
}

/// Checks what can be checked without the photo.
pub fn check_vignette(vignette: &VignetteAdjustment) -> Result<(), String> {
  let values = [
    vignette.amount,
    vignette.midpoint,
    vignette.roundness,
    vignette.feather,
    vignette.highlights,
  ];
  check_numbers("vignette", &values)
}

/// The vignette, made ready for one image.
pub struct VignetteChange {
  /// From -1, dark, to 1, bright.
  pub amount: f32,
  /// How far out it starts. The image's center is 0 and its corners are 1.
  pub start: f32,
  /// How far out it is at its full strength.
  pub end: f32,
  /// How much a dark vignette spares bright pixels, from 0 to 1.
  pub highlights: f32,
  pub shape: Shape,
}

impl VignetteChange {
  /// For an image of a width and height in pixels, which is already cropped. `None` if the amount is
  /// at 0 or left out.
  pub fn new(vignette: &VignetteAdjustment, (width, height): (u32, u32)) -> Option<Self> {
    let amount = read_slider(vignette.amount);
    if amount == 0.0 {
      return None;
    }
    let between = |(least, most): (f32, f32), fraction: f32| least + (most - least) * fraction;
    let halfway = between(
      HALFWAY,
      read_one_way_slider(vignette.midpoint, DEFAULT_MIDPOINT),
    );
    let fade = between(
      FADES,
      read_one_way_slider(vignette.feather, DEFAULT_FEATHER),
    );
    Some(Self {
      amount,
      // The center is never changed, however soft the edge.
      start: (halfway - fade).max(0.0),
      end: halfway + fade,
      highlights: read_one_way_slider(vignette.highlights, 0.0),
      shape: Shape::new(width, height, read_slider(vignette.roundness)),
    })
  }

  /// Applies the vignette to `row`, which is row `y` of the image.
  pub fn apply_to_row(&self, y: usize, row: &mut [[f32; 3]]) {
    let mut strengths = [0.0; PIXELS_AT_ONCE];
    for (part, colors) in row.chunks_mut(PIXELS_AT_ONCE).enumerate() {
      let strengths = &mut strengths[..colors.len()];
      for (column, strength) in strengths.iter_mut().enumerate() {
        let distance = self.shape.distance_out(part * PIXELS_AT_ONCE + column, y);
        *strength = self.amount.abs() * smooth_step(self.start, self.end, distance);
      }
      if strengths.iter().all(|strength| *strength == 0.0) {
        continue;
      }
      if self.amount < 0.0 {
        darken(colors, strengths, self.highlights);
      } else {
        brighten(colors, strengths);
      }
    }
  }
}

impl Shape {
  /// `roundness` goes from -1, nearly a rectangle, over 0, an ellipse as wide and tall as the photo,
  /// to 1, a circle.
  fn new(width: u32, height: u32, roundness: f32) -> Self {
    let (center_x, center_y) = (width as f32 / 2.0, height as f32 / 2.0);
    let circle_radius = (center_x * center_y).sqrt();
    let to_circle = roundness.max(0.0);
    let mut shape = Self {
      center_x,
      center_y,
      radius_x: center_x + (circle_radius - center_x) * to_circle,
      radius_y: center_y + (circle_radius - center_y) * to_circle,
      power: 2.0 + (SQUAREST_POWER - 2.0) * (-roundness).max(0.0),
      corner: 1.0,
    };
    shape.corner = shape.distance(center_x, center_y);
    shape
  }

  /// How far out a pixel is, from 0 at the photo's center to 1 at its corners.
  fn distance_out(&self, x: usize, y: usize) -> f32 {
    self.distance(
      (x as f32 + 0.5 - self.center_x).abs(),
      (y as f32 + 0.5 - self.center_y).abs(),
    ) / self.corner
  }

  /// How far out a point is, by the radii alone, from how far across and down it is from the center.
  fn distance(&self, across: f32, down: f32) -> f32 {
    let (across, down) = (across / self.radius_x, down / self.radius_y);
    if self.power == 2.0 {
      return across.hypot(down);
    }
    (across.powf(self.power) + down.powf(self.power)).powf(1.0 / self.power)
  }
}

/// Darkens each color by its strength, from 0 to 1, as if less light had fallen on the scene there.
/// `highlights`, from 0 to 1, spares bright pixels, so lamps and a bright sky keep their shine.
fn darken(colors: &mut [[f32; 3]], strengths: &[f32], highlights: f32) {
  let mut darkened = [[0.0; 3]; PIXELS_AT_ONCE];
  let darkened = &mut darkened[..colors.len()];
  darkened.copy_from_slice(colors);
  restore_scene_light(darkened);
  for ((light, [red, green, blue]), strength) in darkened.iter_mut().zip(&*colors).zip(strengths) {
    let strongest = red.max(*green).max(*blue);
    let spared = highlights * smooth_step(SPARED_HIGHLIGHTS.0, SPARED_HIGHLIGHTS.1, strongest);
    let gain = fast_exp2(-DARKENING_STOPS * strength * (1.0 - spared));
    *light = light.map(|value| value * gain);
  }
  finish_scene_light(darkened);
  for ((color, darkened), strength) in colors.iter_mut().zip(darkened).zip(strengths) {
    // What the vignette doesn't reach stays exactly as it is.
    if *strength > 0.0 {
      *color = *darkened;
    }
  }
}

/// Mixes each color with white by its strength, from 0 to 1.
fn brighten(colors: &mut [[f32; 3]], strengths: &[f32]) {
  for (color, strength) in colors.iter_mut().zip(strengths) {
    let white = strength.powf(BRIGHTENING_POWER);
    *color = color.map(|value| value + (1.0 - value) * white);
  }
}
