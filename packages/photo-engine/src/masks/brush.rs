//! A brush: strokes painted with many round dabs, one over the other.
//!
//! Each dab moves what is below it towards its density: up when it paints, and down to nothing when
//! its density is 0, as with the eraser. So their order matters.

use crate::adjustments::BrushDab;
use crate::slider::read_one_way_slider;
use crate::smooth_step::smooth_step;

/// What a radius of 1 is: as many pixels as the photo is wide, both across and down. Adobe doesn't
/// document it. This fits what others measured on Lightroom's exports.
const RADIUS_IN_PHOTO_WIDTHS: f64 = 1.0;
/// How much of its radius the hardest brush is at full strength, before its edge fades out.
const HARDEST_CENTER: f32 = 0.87;
/// How much one dab lays down at a low flow, compared with the flow itself. The dabs of a stroke
/// overlap many times, so with all of the flow in each, a stroke would soon be at full strength.
const DAB_SHARE_OF_FLOW: f32 = 0.13;
/// What the flow and the density are when a dab doesn't say, and at most.
const FULL: f64 = 100.0;

/// The dabs on a photo, in the order they were painted.
pub struct Brush {
  pub dabs: Vec<PlacedDab>,
}

/// A dab in pixels, with its settings from 0 to 1.
pub struct PlacedDab {
  pub center_x: f32,
  pub center_y: f32,
  pub radius: f32,
  /// How much of the radius is at full strength.
  pub center_part: f32,
  /// How much a soft brush gathers its strength in the middle.
  pub softness: f32,
  /// How far the center goes towards the density.
  pub deposit: f32,
  pub density: f32,
}

impl Brush {
  /// Places `dabs` on a photo of a size in pixels. Those that can't leave a mark are left out.
  pub fn new(dabs: &[BrushDab], size: (f64, f64)) -> Self {
    let dabs = dabs
      .iter()
      .map(|dab| PlacedDab::new(dab, size))
      .filter(|dab| dab.radius > 0.0 && dab.deposit > 0.0)
      .collect();
    Self { dabs }
  }

  /// Writes how strongly each pixel of row `y` is painted. Goes only through the pixels each dab
  /// covers, as there can be thousands of dabs.
  pub fn fill_row(&self, y: usize, strengths: &mut [f32]) {
    strengths.fill(0.0);
    for dab in &self.dabs {
      dab.paint_row(y, strengths);
    }
  }
}

impl PlacedDab {
  fn new(dab: &BrushDab, (width, height): (f64, f64)) -> Self {
    let feather = read_one_way_slider(Some(dab.feather), FULL);
    let flow = read_one_way_slider(dab.flow, FULL);
    Self {
      center_x: (dab.center_x * width) as f32,
      center_y: (dab.center_y * height) as f32,
      radius: (dab.radius * RADIUS_IN_PHOTO_WIDTHS * width) as f32,
      center_part: (1.0 - feather).min(HARDEST_CENTER),
      softness: feather.powi(4),
      // Close to a small share of a low flow, and all of it at full flow.
      deposit: DAB_SHARE_OF_FLOW * flow / (1.0 - flow + DAB_SHARE_OF_FLOW * flow),
      density: read_one_way_slider(dab.density, FULL),
    }
  }

  /// Paints the part of the dab that lies on row `y`.
  fn paint_row(&self, y: usize, strengths: &mut [f32]) {
    let down = y as f32 + 0.5 - self.center_y;
    if down.abs() >= self.radius {
      return;
    }
    let half_width = (self.radius * self.radius - down * down).sqrt();
    // Rust's conversion keeps numbers below 0 at 0.
    let first = (self.center_x - half_width) as usize;
    let end = ((self.center_x + half_width).ceil() as usize).min(strengths.len());
    for (x, strength) in strengths.iter_mut().enumerate().take(end).skip(first) {
      let across = x as f32 + 0.5 - self.center_x;
      let distance = (across * across + down * down).sqrt() / self.radius;
      *strength += (self.density - *strength) * self.deposit * self.strength_at(distance);
    }
  }

  /// How strong the dab is from 0, at its center, to 1, at its edge. A soft brush fades from the
  /// center on, and faster than a hard one, so it has half its strength at a third of its radius.
  fn strength_at(&self, distance: f32) -> f32 {
    let strength = 1.0 - smooth_step(self.center_part, 1.0, distance);
    strength * (1.0 - self.softness + self.softness * strength * strength)
  }
}
