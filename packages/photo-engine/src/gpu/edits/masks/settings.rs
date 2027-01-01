//! The mask groups of one photo in the form the programs read them, as `settings.wgsl` beside this
//! declares it. Both must have the same fields in the same order.

use super::super::image_places::ImagePlace;
use super::super::settings::{Tone, WhiteBalance, map_or_unused};
use super::super::tables::Tables;
use super::brush_tiles::BrushTiles;
use crate::adjustments::MaskOp;
use crate::masks::MaskChange;
use crate::masks::local_change::SceneLightChange;
use crate::masks::selection::{self, Area};
use crate::masks::{color_range, linear_gradient, luminance_range, radial_gradient};
use bytemuck::{Pod, Zeroable};

/// The fields are those of `linear_gradient::LinearGradient`.
#[repr(C)]
#[derive(Clone, Copy, Default, Pod, Zeroable)]
struct LinearGradient {
  first: f32,
  per_column: f32,
  per_row: f32,
  unused: u32,
}

/// The fields are those of `radial_gradient::RadialGradient`.
#[repr(C)]
#[derive(Clone, Copy, Default, Pod, Zeroable)]
struct RadialGradient {
  center_x: f32,
  center_y: f32,
  per_column_x: f32,
  per_column_y: f32,
  per_row_x: f32,
  per_row_y: f32,
  fade_start: f32,
  fade_end: f32,
  fade_power: f32,
  unused: [u32; 3],
}

/// The fields are those of `luminance_range::LuminanceRange`.
#[repr(C)]
#[derive(Clone, Copy, Default, Pod, Zeroable)]
struct LuminanceRange {
  fade_in_start: f32,
  min: f32,
  max: f32,
  fade_out_end: f32,
}

#[repr(C)]
#[derive(Clone, Copy, Default, Pod, Zeroable)]
struct ColorRange {
  /// Where its samples are among the tables, with three numbers each.
  first_sample: u32,
  sample_count: u32,
  /// How different the last selected color is.
  reach: f32,
  unused: u32,
}

/// What a shape is. `selection.wgsl` has the same numbers.
enum ShapeKind {
  Linear = 0,
  Radial = 1,
  Brush = 2,
  LuminanceRange = 3,
  ColorRange = 4,
}

/// One shape of a group. Only the fields of its own kind are used.
#[repr(C)]
#[derive(Clone, Copy, Default, Pod, Zeroable)]
pub struct Shape {
  /// A `ShapeKind`.
  kind: u32,
  /// How it combines with the shapes before it, as `op_number` numbers that.
  op: u32,
  is_inverted: u32,
  /// Where the tiles of a brush start, among those of all brushes.
  first_tile: u32,
  linear: LinearGradient,
  radial: RadialGradient,
  luminance: LuminanceRange,
  color: ColorRange,
}

#[repr(C, align(16))]
#[derive(Clone, Copy, Pod, Zeroable)]
pub struct MaskGroup {
  /// Where its shapes are, among those of all groups.
  first_shape: u32,
  shape_count: u32,
  /// Whether the finished area is turned inside out.
  is_inverted: u32,
  /// Whether any slider but saturation is used.
  changes_scene_light: u32,
  white_balance: WhiteBalance,
  tone: Tone,
  /// From -1 to 1. 0 if it isn't used.
  clarity: f32,
  /// From -1 to 1. 0 if it isn't used.
  saturation: f32,
  unused: [u32; 2],
}

/// The groups of a photo, and the shapes and dabs of all of them.
pub struct MaskSettings {
  pub groups: Vec<MaskGroup>,
  pub shapes: Vec<Shape>,
  pub brushes: BrushTiles,
}

impl MaskSettings {
  /// Puts the curves and colors the groups need in `tables`. Fails if their brushes need too much memory.
  pub fn new(
    masks: &[MaskChange],
    photo: &ImagePlace,
    tables: &mut Tables,
  ) -> Result<Self, String> {
    let mut shapes = Vec::new();
    let mut brushes = BrushTiles::new(photo);
    let mut groups = Vec::with_capacity(masks.len());
    for mask in masks {
      groups.push(MaskGroup::new(mask, shapes.len(), tables));
      for shape in &mask.selection.shapes {
        shapes.push(Shape::new(shape, &mut brushes, tables)?);
      }
    }
    Ok(Self {
      groups,
      shapes,
      brushes,
    })
  }
}

impl MaskGroup {
  fn new(mask: &MaskChange, first_shape: usize, tables: &mut Tables) -> Self {
    let scene_light = mask.change.scene_light.as_ref();
    let saturation = mask.change.saturation.as_ref();
    let correction = scene_light.and_then(|change| change.white_balance.as_ref());
    Self {
      first_shape: first_shape as u32,
      shape_count: mask.selection.shapes.len() as u32,
      is_inverted: mask.selection.inverted.into(),
      changes_scene_light: scene_light.is_some().into(),
      white_balance: correction.map_or_else(WhiteBalance::default, WhiteBalance::everywhere),
      tone: map_or_unused(&mask.change.scene_light, |change: &SceneLightChange| {
        Tone::new(&change.tone, tables)
      }),
      clarity: scene_light
        .and_then(|change| change.clarity.as_ref())
        .map_or(0.0, |clarity| clarity.amount),
      saturation: saturation.map_or(0.0, |saturation| saturation.amount),
      unused: [0; 2],
    }
  }
}

impl Shape {
  fn new(
    shape: &selection::Shape,
    brushes: &mut BrushTiles,
    tables: &mut Tables,
  ) -> Result<Self, String> {
    let (kind, fields) = match &shape.area {
      Area::Linear(gradient) => (ShapeKind::Linear, Self::of_linear_gradient(gradient)),
      Area::Radial(gradient) => (ShapeKind::Radial, Self::of_radial_gradient(gradient)),
      Area::Brush(brush) => (
        ShapeKind::Brush,
        Self {
          first_tile: brushes.add(brush)?,
          ..Self::default()
        },
      ),
      Area::Luminance(range) => (ShapeKind::LuminanceRange, Self::of_luminance_range(range)),
      Area::Color(range) => (ShapeKind::ColorRange, Self::of_color_range(range, tables)),
    };
    Ok(Self {
      kind: kind as u32,
      op: op_number(shape.op),
      is_inverted: shape.inverted.into(),
      ..fields
    })
  }

  fn of_linear_gradient(gradient: &linear_gradient::LinearGradient) -> Self {
    Self {
      linear: LinearGradient {
        first: gradient.first,
        per_column: gradient.per_column,
        per_row: gradient.per_row,
        unused: 0,
      },
      ..Self::default()
    }
  }

  fn of_radial_gradient(gradient: &radial_gradient::RadialGradient) -> Self {
    Self {
      radial: RadialGradient {
        center_x: gradient.center.0,
        center_y: gradient.center.1,
        per_column_x: gradient.per_column.0,
        per_column_y: gradient.per_column.1,
        per_row_x: gradient.per_row.0,
        per_row_y: gradient.per_row.1,
        fade_start: gradient.fade_start,
        fade_end: gradient.fade_end,
        fade_power: gradient.fade_power,
        unused: [0; 3],
      },
      ..Self::default()
    }
  }

  fn of_luminance_range(range: &luminance_range::LuminanceRange) -> Self {
    Self {
      luminance: LuminanceRange {
        fade_in_start: range.fade_in_start,
        min: range.min,
        max: range.max,
        fade_out_end: range.fade_out_end,
      },
      ..Self::default()
    }
  }

  fn of_color_range(range: &color_range::ColorRange, tables: &mut Tables) -> Self {
    Self {
      color: ColorRange {
        first_sample: tables.add(range.samples.iter().copied().flatten()),
        sample_count: range.samples.len() as u32,
        reach: range.reach,
        unused: 0,
      },
      ..Self::default()
    }
  }
}

/// How `selection.wgsl` numbers the ways shapes combine.
fn op_number(op: &MaskOp) -> u32 {
  match op {
    MaskOp::Add => 0,
    MaskOp::Subtract => 1,
    MaskOp::Intersect => 2,
  }
}
