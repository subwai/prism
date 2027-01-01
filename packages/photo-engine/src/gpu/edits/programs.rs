//! The programs that edit photos, and the files each is joined from.
//!
//! A file's constants come from the step for the processor that it repeats. So each is written down
//! once, and both ways to render use the same.

use super::photo_source::PHOTO_SOURCE;
use crate::gpu::program::{Program, SourceFile};
use crate::working_space::LUMINANCE_WEIGHTS;
use crate::{
  brightness_stops, color, curve_table, display_p3, srgb_curve, tone, vignette, white_balance,
};
use color::{color_changes, hue_bands};
use wgpu::Device;

pub const SETTINGS: SourceFile = SourceFile {
  text: include_str!("settings.wgsl"),
  constants: &[],
};
pub const CURVE_TABLE: SourceFile = SourceFile {
  text: include_str!("shared/curve_table.wgsl"),
  constants: &[("CURVE_STEPS", curve_table::STEPS as f64)],
};
pub const WHITE_BALANCE: SourceFile = SourceFile {
  text: include_str!("shared/white_balance.wgsl"),
  constants: &[("NEARLY_BLOWN_OUT", white_balance::NEARLY_BLOWN_OUT as f64)],
};
const SCENE_LIGHT: SourceFile = SourceFile {
  text: include_str!("shared/scene_light.wgsl"),
  constants: &[],
};
pub const LUMINANCE: SourceFile = SourceFile {
  text: include_str!("shared/luminance.wgsl"),
  constants: &[
    ("RED_LUMINANCE", LUMINANCE_WEIGHTS[0] as f64),
    ("GREEN_LUMINANCE", LUMINANCE_WEIGHTS[1] as f64),
    ("BLUE_LUMINANCE", LUMINANCE_WEIGHTS[2] as f64),
  ],
};
pub const BRIGHTNESS_STOPS: SourceFile = SourceFile {
  text: include_str!("shared/brightness_stops.wgsl"),
  constants: &[("DARKEST_STOPS", brightness_stops::DARKEST_STOPS as f64)],
};
pub const OKLAB: SourceFile = SourceFile {
  text: include_str!("shared/oklab.wgsl"),
  constants: &[
    ("STRONGEST_CHROMA", color_changes::STRONGEST_CHROMA as f64),
    ("MOST_DARKENING", color_changes::MOST_DARKENING as f64),
    ("MOST_BRIGHTENING", color_changes::MOST_BRIGHTENING as f64),
  ],
};
pub const NEAREST_CELLS: SourceFile = SourceFile {
  text: include_str!("shared/nearest_cells.wgsl"),
  constants: &[],
};
pub const TONE: SourceFile = SourceFile {
  text: include_str!("shared/tone.wgsl"),
  constants: &[
    ("SHADOWS_STOPS", tone::SHADOWS_STOPS as f64),
    ("SHADOWS_RANGE_START", tone::SHADOWS_RANGE.0 as f64),
    ("SHADOWS_RANGE_END", tone::SHADOWS_RANGE.1 as f64),
    ("HIGHLIGHTS_STOPS", tone::HIGHLIGHTS_STOPS as f64),
    ("HIGHLIGHTS_RANGE_START", tone::HIGHLIGHTS_RANGE.0 as f64),
    ("HIGHLIGHTS_RANGE_END", tone::HIGHLIGHTS_RANGE.1 as f64),
    ("HIGHLIGHTS_AT_WHITE", tone::HIGHLIGHTS_AT_WHITE as f64),
  ],
};
pub const MEASURE_CELLS: SourceFile = SourceFile {
  text: include_str!("areas/measure_cells.wgsl"),
  constants: &[],
};
const AVERAGE_WINDOWS: SourceFile = SourceFile {
  text: include_str!("areas/average_windows.wgsl"),
  constants: &[],
};
const FIT_TONE_LINES: SourceFile = SourceFile {
  text: include_str!("areas/fit_lines.wgsl"),
  constants: &[("DETAIL_STOPS", tone::DETAIL_STOPS as f64)],
};
const GLOBAL_ADJUSTMENTS: SourceFile = SourceFile {
  text: include_str!("global_adjustments.wgsl"),
  constants: &[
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
const CONVERT_PHOTO: SourceFile = SourceFile {
  text: include_str!("photo_source/convert_photo.wgsl"),
  constants: &[],
};
const STRAIGHTEN: SourceFile = SourceFile {
  text: include_str!("straighten.wgsl"),
  constants: &[],
};
const SHRINK_ACROSS: SourceFile = SourceFile {
  text: concat!(
    include_str!("shrinking/settings.wgsl"),
    include_str!("shrinking/shrink_across.wgsl"),
  ),
  constants: &[],
};
/// Shrinks that down, for the file after it to store.
const SHRINK_DOWN: SourceFile = SourceFile {
  text: concat!(
    include_str!("shrinking/settings.wgsl"),
    include_str!("shrinking/shrink_down.wgsl"),
  ),
  constants: &[],
};
const STORE_SHRUNK_PHOTO: SourceFile = SourceFile {
  text: include_str!("shrinking/store_shrunk_photo.wgsl"),
  constants: &[],
};
const FINISH_SHRUNK: SourceFile = SourceFile {
  text: include_str!("shrinking/finish_shrunk.wgsl"),
  constants: &[],
};
const READ_CROPPED: SourceFile = SourceFile {
  text: include_str!("read_cropped.wgsl"),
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
const ADJUST: [SourceFile; 11] = [
  SETTINGS,
  CURVE_TABLE,
  PHOTO_SOURCE,
  WHITE_BALANCE,
  SCENE_LIGHT,
  LUMINANCE,
  BRIGHTNESS_STOPS,
  NEAREST_CELLS,
  TONE,
  OKLAB,
  GLOBAL_ADJUSTMENTS,
];

pub struct EditPrograms {
  /// The steps that shrink the photo before its edits, with `shrink_across` between them.
  pub convert_photo: Program,
  pub store_shrunk_photo: Program,
  /// The steps that find the areas highlights and shadows go by.
  pub measure_cells: Program,
  pub average_windows: Program,
  pub fit_tone_lines: Program,
  /// White balance, tone, curves and colors.
  pub adjust_whole_photo: Program,
  /// Samples a turned crop.
  pub straighten: Program,
  /// The first of the two steps that shrink an image.
  pub shrink_across: Program,
  /// The last program adds the vignette and color grading, and stores the photo in Display P3. It also
  /// does what is left to do before those, as a program of its own for that would take one more large
  /// buffer. This one does the second step that shrinks the cropped photo.
  pub shrink_and_finish: Program,
  /// The last program for a photo that isn't shrunk, with nothing left to do.
  pub finish_cropped: Program,
  /// The last program for a photo that is neither straightened nor shrunk, and has no masks. It does
  /// `adjust_whole_photo` too, so it is the only one.
  pub adjust_and_finish: Program,
}

impl EditPrograms {
  pub fn compile(device: &Device) -> Self {
    let compile = |start: &str, files: &[SourceFile]| Program::compile(device, start, files);
    let measure_cells = [
      SETTINGS,
      CURVE_TABLE,
      PHOTO_SOURCE,
      WHITE_BALANCE,
      SCENE_LIGHT,
      LUMINANCE,
      BRIGHTNESS_STOPS,
      MEASURE_CELLS,
    ];
    let shrink_and_finish = [
      SETTINGS,
      CURVE_TABLE,
      OKLAB,
      SHRINK_DOWN,
      FINISH_SHRUNK,
      FINISH_PHOTO,
    ];
    let finish_cropped = [SETTINGS, CURVE_TABLE, OKLAB, READ_CROPPED, FINISH_PHOTO];
    let adjust_and_finish = [&ADJUST[..], &[ADJUST_FINISHED, FINISH_PHOTO]].concat();
    Self {
      convert_photo: compile("convert_photo", &[SETTINGS, PHOTO_SOURCE, CONVERT_PHOTO]),
      store_shrunk_photo: compile(
        "store_shrunk_photo",
        &[SETTINGS, SHRINK_DOWN, STORE_SHRUNK_PHOTO],
      ),
      measure_cells: compile("measure_cells", &measure_cells),
      average_windows: compile("average_windows", &[AVERAGE_WINDOWS]),
      fit_tone_lines: compile("fit_lines", &[SETTINGS, FIT_TONE_LINES]),
      adjust_whole_photo: compile("adjust_whole_photo", &ADJUST),
      straighten: compile("straighten", &[SETTINGS, STRAIGHTEN]),
      shrink_across: compile("shrink_across", &[SETTINGS, SHRINK_ACROSS]),
      shrink_and_finish: compile("finish_photo", &shrink_and_finish),
      finish_cropped: compile("finish_photo", &finish_cropped),
      adjust_and_finish: compile("finish_photo", &adjust_and_finish),
    }
  }
}
