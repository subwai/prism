//! The programs that edit photos, and the files each is joined from.
//!
//! A file's constants come from the step for the processor that it repeats. So each is written down
//! once, and both ways to render use the same.

use crate::gpu::program::{Program, SourceFile};
use crate::working_space::LUMINANCE_WEIGHTS;
use crate::{
  brightness_stops, color, curve_table, display_p3, srgb_curve, tone, vignette, white_balance,
};
use color::{color_changes, hue_bands};
use wgpu::Device;

const SETTINGS: SourceFile = SourceFile {
  text: include_str!("settings.wgsl"),
  constants: &[],
};
const CURVE_TABLE: SourceFile = SourceFile {
  text: include_str!("shared/curve_table.wgsl"),
  constants: &[("CURVE_STEPS", curve_table::STEPS as f64)],
};
const UNPACK: SourceFile = SourceFile {
  text: include_str!("shared/unpack_srgb_p3.wgsl"),
  constants: &[],
};
const SCENE_LIGHT: SourceFile = SourceFile {
  text: include_str!("shared/scene_light.wgsl"),
  constants: &[("NEARLY_BLOWN_OUT", white_balance::NEARLY_BLOWN_OUT as f64)],
};
const LUMINANCE: SourceFile = SourceFile {
  text: include_str!("shared/luminance.wgsl"),
  constants: &[
    ("RED_LUMINANCE", LUMINANCE_WEIGHTS[0] as f64),
    ("GREEN_LUMINANCE", LUMINANCE_WEIGHTS[1] as f64),
    ("BLUE_LUMINANCE", LUMINANCE_WEIGHTS[2] as f64),
  ],
};
const BRIGHTNESS_STOPS: SourceFile = SourceFile {
  text: include_str!("shared/brightness_stops.wgsl"),
  constants: &[("DARKEST_STOPS", brightness_stops::DARKEST_STOPS as f64)],
};
const OKLAB: SourceFile = SourceFile {
  text: include_str!("shared/oklab.wgsl"),
  constants: &[
    ("STRONGEST_CHROMA", color_changes::STRONGEST_CHROMA as f64),
    ("MOST_DARKENING", color_changes::MOST_DARKENING as f64),
    ("MOST_BRIGHTENING", color_changes::MOST_BRIGHTENING as f64),
  ],
};
const FIND_AREAS: SourceFile = SourceFile {
  text: include_str!("find_areas.wgsl"),
  constants: &[("DETAIL_STOPS", tone::DETAIL_STOPS as f64)],
};
const AVERAGE_WINDOWS: SourceFile = SourceFile {
  text: include_str!("average_windows.wgsl"),
  constants: &[],
};
const GLOBAL_ADJUSTMENTS: SourceFile = SourceFile {
  text: include_str!("global_adjustments.wgsl"),
  constants: &[
    ("SHADOWS_STOPS", tone::SHADOWS_STOPS as f64),
    ("SHADOWS_RANGE_START", tone::SHADOWS_RANGE.0 as f64),
    ("SHADOWS_RANGE_END", tone::SHADOWS_RANGE.1 as f64),
    ("HIGHLIGHTS_STOPS", tone::HIGHLIGHTS_STOPS as f64),
    ("HIGHLIGHTS_RANGE_START", tone::HIGHLIGHTS_RANGE.0 as f64),
    ("HIGHLIGHTS_RANGE_END", tone::HIGHLIGHTS_RANGE.1 as f64),
    ("HIGHLIGHTS_AT_WHITE", tone::HIGHLIGHTS_AT_WHITE as f64),
    ("HUE_STEPS", hue_bands::STEPS as f64),
    ("CLEAR_HUE_CHROMA", hue_bands::CLEAR_HUE_CHROMA as f64),
    (
      "VIBRANCE_STRENGTHENING",
      color::VIBRANCE_STRENGTHENING as f64,
    ),
    ("VIBRANCE_WEAKENING", color::VIBRANCE_WEAKENING as f64),
    ("SKIN_REACH", color::SKIN_REACH as f64),
    ("SKIN_PROTECTION", color::SKIN_PROTECTION as f64),
  ],
};
const STRAIGHTEN: SourceFile = SourceFile {
  text: include_str!("straighten.wgsl"),
  constants: &[],
};
const SHRINK_ACROSS: SourceFile = SourceFile {
  text: include_str!("shrink_across.wgsl"),
  constants: &[],
};
const SHRINK_DOWN: SourceFile = SourceFile {
  text: include_str!("shrink_down.wgsl"),
  constants: &[],
};
const READ_STRAIGHTENED: SourceFile = SourceFile {
  text: include_str!("read_straightened.wgsl"),
  constants: &[],
};
const ADJUST_FINISHED: SourceFile = SourceFile {
  text: include_str!("adjust_finished.wgsl"),
  constants: &[],
};
const FINISH_PHOTO: SourceFile = SourceFile {
  text: include_str!("finish_photo.wgsl"),
  constants: &[
    ("DARKENING_STOPS", vignette::DARKENING_STOPS as f64),
    ("BRIGHTENING_POWER", vignette::BRIGHTENING_POWER as f64),
    (
      "SPARED_HIGHLIGHTS_START",
      vignette::SPARED_HIGHLIGHTS.0 as f64,
    ),
    (
      "SPARED_HIGHLIGHTS_END",
      vignette::SPARED_HIGHLIGHTS.1 as f64,
    ),
    ("STRAIGHT_LIGHT", srgb_curve::STRAIGHT_LIGHT),
    ("STRAIGHT_SLOPE", srgb_curve::STRAIGHT_SLOPE),
    ("CURVE_SCALE", srgb_curve::CURVE_SCALE),
    ("CURVE_OFFSET", srgb_curve::CURVE_OFFSET),
    ("CURVE_POWER", srgb_curve::CURVE_POWER),
    ("LIGHT_STEPS", display_p3::LIGHT_STEPS as f64),
  ],
};

/// Everything that `GLOBAL_ADJUSTMENTS` calls, and itself.
const ADJUST: [SourceFile; 8] = [
  SETTINGS,
  CURVE_TABLE,
  UNPACK,
  SCENE_LIGHT,
  LUMINANCE,
  BRIGHTNESS_STOPS,
  OKLAB,
  GLOBAL_ADJUSTMENTS,
];

pub struct EditPrograms {
  /// The steps that find the areas highlights and shadows go by.
  pub measure_cells: Program,
  pub average_windows: Program,
  pub fit_lines: Program,
  /// White balance, tone, curves and colors.
  pub adjust_whole_photo: Program,
  /// Samples a turned crop.
  pub straighten: Program,
  /// The first of the two steps that shrink an image.
  pub shrink_across: Program,
  /// The last program adds the vignette and color grading, and stores the photo in Display P3. It also
  /// does what is left to do before those, as a program of its own for that would take one more large
  /// buffer. This one does the second step that shrinks an image.
  pub shrink_and_finish: Program,
  /// The last program for a photo that is straightened and not shrunk, with nothing left to do.
  pub finish_straightened: Program,
  /// The last program for a photo that is neither. It does `adjust_whole_photo` too, so it is the only one.
  pub adjust_and_finish: Program,
}

impl EditPrograms {
  pub fn compile(device: &Device) -> Self {
    let compile = |start: &str, files: &[SourceFile]| Program::compile(device, start, files);
    let find_areas = [
      SETTINGS,
      CURVE_TABLE,
      UNPACK,
      SCENE_LIGHT,
      LUMINANCE,
      BRIGHTNESS_STOPS,
      FIND_AREAS,
    ];
    let shrink_and_finish = [SETTINGS, CURVE_TABLE, OKLAB, SHRINK_DOWN, FINISH_PHOTO];
    let finish_straightened = [
      SETTINGS,
      CURVE_TABLE,
      OKLAB,
      READ_STRAIGHTENED,
      FINISH_PHOTO,
    ];
    let adjust_and_finish = [&ADJUST[..], &[ADJUST_FINISHED, FINISH_PHOTO]].concat();
    Self {
      measure_cells: compile("measure_cells", &find_areas),
      average_windows: compile("average_windows", &[AVERAGE_WINDOWS]),
      fit_lines: compile("fit_lines", &find_areas),
      adjust_whole_photo: compile("adjust_whole_photo", &ADJUST),
      straighten: compile("straighten", &[SETTINGS, STRAIGHTEN]),
      shrink_across: compile("shrink_across", &[SETTINGS, SHRINK_ACROSS]),
      shrink_and_finish: compile("finish_photo", &shrink_and_finish),
      finish_straightened: compile("finish_photo", &finish_straightened),
      adjust_and_finish: compile("finish_photo", &adjust_and_finish),
    }
  }
}
