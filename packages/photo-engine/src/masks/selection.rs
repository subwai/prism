//! The area a mask group selects: its shapes, combined in order.
//!
//! How strongly a pixel is selected goes from 0 to 1. Shapes combine like chances do, so soft edges
//! that overlap stay smooth: adding leaves unselected only what both leave out, and cutting a shape
//! away is the same as keeping the overlap with its outside. Lightroom itself records an overlap that
//! way.

use super::brush::Brush;
use super::color_range::{ColorExtent, ColorRange};
use super::linear_gradient::LinearGradient;
use super::luminance_range::LuminanceRange;
use super::radial_gradient::RadialGradient;
use crate::adjustments::{MaskGroup, MaskOp, MaskShape};
use crate::slider::check_numbers;

/// The area of a group, made ready for photos of one size.
pub struct Selection<'a> {
  shapes: Vec<Shape<'a>>,
  /// Whether the finished area is turned inside out.
  inverted: bool,
}

struct Shape<'a> {
  op: &'a MaskOp,
  /// Whether everything outside the shape counts, instead of the inside.
  inverted: bool,
  area: Area,
}

/// What a shape selects by itself.
enum Area {
  Linear(LinearGradient),
  Radial(RadialGradient),
  Brush(Brush),
  Luminance(LuminanceRange),
  Color(ColorRange),
}

/// Checks what can be checked without the photo.
pub fn check(shape: &MaskShape) -> Result<(), String> {
  let check = |values: &[f64]| {
    values
      .iter()
      .try_for_each(|value| check_numbers("mask", &[Some(*value)]))
  };
  match shape {
    MaskShape::Linear {
      zero_x,
      zero_y,
      full_x,
      full_y,
      ..
    } => check(&[*zero_x, *zero_y, *full_x, *full_y]),
    MaskShape::Radial {
      top,
      left,
      bottom,
      right,
      angle,
      feather,
      midpoint,
      ..
    } => check(&[*top, *left, *bottom, *right, *angle, *feather, *midpoint]),
    MaskShape::Brush { dabs, .. } => dabs.iter().try_for_each(|dab| {
      check(&[dab.center_x, dab.center_y, dab.radius, dab.feather])?;
      check_numbers("mask", &[dab.flow, dab.density])
    }),
    MaskShape::LuminanceRange {
      min,
      max,
      falloff_low,
      falloff_high,
      ..
    } => check(&[*min, *max, *falloff_low, *falloff_high]),
    MaskShape::ColorRange {
      samples, amount, ..
    } => {
      check(&[*amount])?;
      samples
        .iter()
        .try_for_each(|(first, second, third)| check(&[*first, *second, *third]))
    }
  }
}

impl<'a> Selection<'a> {
  /// Places the shapes of `group` on a photo of a width and height in pixels.
  pub fn new(group: &'a MaskGroup, size: (u32, u32)) -> Self {
    Self {
      shapes: group
        .shapes
        .iter()
        .map(|shape| Shape::new(shape, size))
        .collect(),
      inverted: group.inverted,
    }
  }

  /// Whether a shape goes by the photo's colors, and so needs their extent.
  pub fn needs_color_extent(&self) -> bool {
    self
      .shapes
      .iter()
      .any(|shape| matches!(shape.area, Area::Color(_)))
  }

  /// Writes how strongly each pixel of row `y` is selected, whose colors are `row`, in a photo whose
  /// colors span `extent`. `shape_strengths` is room to work in, as long as the row.
  pub fn fill_row(
    &self,
    y: usize,
    row: &[[f32; 3]],
    extent: &ColorExtent,
    selected: &mut [f32],
    shape_strengths: &mut [f32],
  ) {
    selected.fill(0.0);
    for shape in &self.shapes {
      shape.area.fill_row(y, row, extent, shape_strengths);
      for (selected, strength) in selected.iter_mut().zip(&*shape_strengths) {
        // Numbers too large to calculate with can end as "not a number", which this turns to 0.
        let strength = strength.max(0.0).min(1.0);
        let strength = invert_if(shape.inverted, strength);
        *selected = match shape.op {
          MaskOp::Add => *selected + strength - *selected * strength,
          MaskOp::Subtract => *selected * (1.0 - strength),
          MaskOp::Intersect => *selected * strength,
        };
      }
    }
    if self.inverted {
      for selected in selected {
        *selected = 1.0 - *selected;
      }
    }
  }
}

fn invert_if(inverted: bool, strength: f32) -> f32 {
  if inverted { 1.0 - strength } else { strength }
}

impl<'a> Shape<'a> {
  fn new(shape: &'a MaskShape, (width, height): (u32, u32)) -> Self {
    let size = (f64::from(width), f64::from(height));
    let (op, inverted, area) = match shape {
      MaskShape::Linear {
        op,
        inverted,
        zero_x,
        zero_y,
        full_x,
        full_y,
      } => {
        let gradient = LinearGradient::new((*zero_x, *zero_y), (*full_x, *full_y), size);
        (op, inverted, Area::Linear(gradient))
      }
      MaskShape::Radial {
        op,
        inverted,
        top,
        left,
        bottom,
        right,
        angle,
        feather,
        midpoint,
      } => {
        let corners = [(*left, *top), (*right, *bottom)];
        let gradient = RadialGradient::new(corners, *angle, *feather, *midpoint, size);
        (op, inverted, Area::Radial(gradient))
      }
      MaskShape::Brush { op, inverted, dabs } => {
        (op, inverted, Area::Brush(Brush::new(dabs, size)))
      }
      MaskShape::LuminanceRange {
        op,
        inverted,
        min,
        max,
        falloff_low,
        falloff_high,
      } => {
        let range = LuminanceRange::new((*min, *max), (*falloff_low, *falloff_high));
        (op, inverted, Area::Luminance(range))
      }
      MaskShape::ColorRange {
        op,
        inverted,
        samples,
        amount,
      } => {
        let range = ColorRange::new(samples, *amount);
        (op, inverted, Area::Color(range))
      }
    };
    Self {
      op,
      inverted: *inverted,
      area,
    }
  }
}

impl Area {
  fn fill_row(&self, y: usize, row: &[[f32; 3]], extent: &ColorExtent, strengths: &mut [f32]) {
    match self {
      Self::Linear(gradient) => gradient.fill_row(y, strengths),
      Self::Radial(gradient) => gradient.fill_row(y, strengths),
      Self::Brush(brush) => brush.fill_row(y, strengths),
      Self::Luminance(range) => range.fill_row(row, strengths),
      Self::Color(range) => range.fill_row(row, extent, strengths),
    }
  }
}
