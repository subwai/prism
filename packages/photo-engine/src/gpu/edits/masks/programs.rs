//! The programs that apply masks, and the files each is joined from.

use super::super::programs::{
  BRIGHTNESS_STOPS, CURVE_TABLE, LUMINANCE, MEASURE_CELLS, NEAREST_CELLS, OKLAB, SETTINGS, TONE,
  WHITE_BALANCE,
};
use super::brush_tiles;
use crate::gpu::program::{Program, SourceFile};
use crate::masks::{self, cie_lab, clarity, color_range, luminance_range};
use wgpu::Device;

const MASK_SETTINGS: SourceFile = SourceFile {
  text: include_str!("settings.wgsl"),
  constants: &[],
};
const ADJUSTED_PHOTO: SourceFile = SourceFile {
  text: include_str!("adjusted_photo.wgsl"),
  constants: &[],
};
const FIT_CLARITY_LINES: SourceFile = SourceFile {
  text: include_str!("../areas/fit_lines.wgsl"),
  constants: &[("DETAIL_STOPS", clarity::DETAIL_STOPS as f64)],
};
const CIE_LAB: SourceFile = SourceFile {
  text: include_str!("cie_lab.wgsl"),
  constants: &[
    ("LINE_END", cie_lab::LINE_END as f64),
    ("LINE_SLOPE", cie_lab::LINE_SLOPE as f64),
    ("LINE_START", cie_lab::LINE_START as f64),
  ],
};
const MEASURE_COLORS: SourceFile = SourceFile {
  text: include_str!("measure_colors.wgsl"),
  constants: &[],
};
const GRADIENTS: SourceFile = SourceFile {
  text: include_str!("gradients.wgsl"),
  constants: &[],
};
const BRUSH: SourceFile = SourceFile {
  text: include_str!("brush.wgsl"),
  constants: &[("TILE_EDGE", brush_tiles::TILE_EDGE as f64)],
};
const RANGES: SourceFile = SourceFile {
  text: include_str!("ranges.wgsl"),
  constants: &[
    ("BRIGHTNESS_ROOT", luminance_range::BRIGHTNESS_ROOT as f64),
    ("FULL_PART", color_range::FULL_PART as f64),
    ("LIGHTNESS_WEIGHT", color_range::LIGHTNESS_WEIGHT as f64),
  ],
};
const SELECTION: SourceFile = SourceFile {
  text: include_str!("selection.wgsl"),
  constants: &[],
};
const LOCAL_CHANGE: SourceFile = SourceFile {
  text: include_str!("local_change.wgsl"),
  constants: &[
    ("CLARITY_STRENGTH", clarity::STRENGTH as f64),
    ("DARK_END_START", clarity::DARK_END.0 as f64),
    ("DARK_END_END", clarity::DARK_END.1 as f64),
    ("BRIGHT_END_START", clarity::BRIGHT_END.0 as f64),
    ("BRIGHT_END_END", clarity::BRIGHT_END.1 as f64),
  ],
};
const APPLY_MASK_GROUP: SourceFile = SourceFile {
  text: include_str!("apply_mask_group.wgsl"),
  constants: &[("MIXING_FLOOR", masks::MIXING_FLOOR as f64)],
};

pub struct MaskPrograms {
  /// The first step that finds the areas of the photo as the masks so far left it. The others are among
  /// the programs for the whole photo.
  pub measure_cells: Program,
  /// Finds the areas clarity goes by.
  pub fit_clarity_lines: Program,
  /// The two steps that measure the extent of the photo's colors.
  pub measure_colors_of_rows: Program,
  pub join_rows: Program,
  /// Selects an area and applies its sliders there.
  pub apply_mask_group: Program,
}

impl MaskPrograms {
  pub fn compile(device: &Device) -> Self {
    let compile = |start: &str, files: &[SourceFile]| Program::compile(device, start, files);
    let measure_cells = [
      SETTINGS,
      CURVE_TABLE,
      ADJUSTED_PHOTO,
      LUMINANCE,
      BRIGHTNESS_STOPS,
      MEASURE_CELLS,
    ];
    let measure_colors = [
      SETTINGS,
      CURVE_TABLE,
      ADJUSTED_PHOTO,
      CIE_LAB,
      MEASURE_COLORS,
    ];
    let apply_mask_group = [
      SETTINGS,
      MASK_SETTINGS,
      CURVE_TABLE,
      ADJUSTED_PHOTO,
      LUMINANCE,
      BRIGHTNESS_STOPS,
      OKLAB,
      CIE_LAB,
      GRADIENTS,
      BRUSH,
      RANGES,
      SELECTION,
      NEAREST_CELLS,
      WHITE_BALANCE,
      TONE,
      LOCAL_CHANGE,
      APPLY_MASK_GROUP,
    ];
    Self {
      measure_cells: compile("measure_cells", &measure_cells),
      fit_clarity_lines: compile("fit_lines", &[SETTINGS, FIT_CLARITY_LINES]),
      measure_colors_of_rows: compile("measure_colors_of_rows", &measure_colors),
      join_rows: compile("join_rows", &measure_colors),
      apply_mask_group: compile("apply_mask_group", &apply_mask_group),
    }
  }
}
