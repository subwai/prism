//! The edits of one photo in the form the programs read them, as `settings.wgsl` declares it. Both
//! must have the same fields in the same order.
//!
//! The card wants the size of each group of fields to be a multiple of 16 bytes. So some end with
//! unused fields, without which this doesn't compile: `Pod` refuses a type with gaps.

use super::image_places::{ImagePlace, ImagePlaces};
use super::lanczos_weights::LanczosWeights;
use super::tables::{CurvePlace, Tables, WeightsPlace};
use crate::color::color_grading::{self, ColorGrading};
use crate::color::color_mixer::HueChange;
use crate::color::oklab::OklabConversion;
use crate::color::{self, Treatment};
use crate::crop::Frame;
use crate::curves::CurvesChange;
use crate::display_p3::working_space_to_display_p3;
use crate::guided_filter::CellGrid;
use crate::masks::cie_lab::LabConversion;
use crate::masks::color_range::ColorExtent;
use crate::photo_pixels::PhotoPixels;
use crate::prepared_pipeline::PreparedPipeline;
use crate::screen_colors::ScreenColors;
use crate::tone::ToneChange;
use crate::vignette::VignetteChange;
use crate::{scene_light, white_balance};
use bytemuck::{Pod, Zeroable};

/// The rows of a matrix for colors. The fourth number of each row is unused.
type ColorMatrix = [[f32; 4]; 3];

#[repr(C, align(16))]
#[derive(Clone, Copy, Pod, Zeroable)]
pub struct Settings {
  photo: ImagePlace,
  cropped: ImagePlace,
  finished: ImagePlace,
  /// From the light of a stored photo's red, green and blue. Only for one that is still stored.
  screen_to_working_space: ColorMatrix,
  working_space_to_display_p3: ColorMatrix,
  oklab: OklabMatrices,
  /// To CIE XYZ, with white at 1 in all three. For the color ranges of masks.
  working_space_to_xyz: ColorMatrix,
  /// From a finished photo to the scene's light.
  restore_curve: CurvePlace,
  /// From the scene's light to a finished photo.
  finish_curve: CurvePlace,
  white_balance: WhiteBalance,
  tone: Tone,
  areas: AreaGrid,
  curves: Curves,
  color: Color,
  frame: TurnedFrame,
  shrinking: Shrinking,
  vignette: Vignette,
  color_grading: Grading,
  /// Whether the steps for the scene's light must go back to it first.
  restores_scene_light: u32,
  /// Where the light of each stored value is among the tables: 256 for red, then green, then blue.
  first_screen_light: u32,
  /// Whether the photo comes as the bytes it is stored as, rather than in the working space.
  is_stored: u32,
  /// Every how many pixels one is measured, to find the extent of the photo's colors.
  color_step: u32,
}

#[repr(C, align(16))]
#[derive(Clone, Copy, Pod, Zeroable)]
struct OklabMatrices {
  light_to_cones: ColorMatrix,
  cone_roots_to_oklab: ColorMatrix,
  oklab_to_cone_roots: ColorMatrix,
  cones_to_light: ColorMatrix,
}

#[repr(C, align(16))]
#[derive(Clone, Copy, Default, Pod, Zeroable)]
pub struct WhiteBalance {
  correction: ColorMatrix,
  is_used: u32,
  /// Whether what is blown out stays white.
  spares_blown_out: u32,
  unused: [u32; 2],
}

#[repr(C, align(16))]
#[derive(Clone, Copy, Default, Pod, Zeroable)]
pub struct Tone {
  /// The curve that ends the step. There is one whenever the step is used.
  curve: CurvePlace,
  /// In stops.
  exposure: f32,
  /// How much light it leaves of each unit of light.
  exposure_gain: f32,
  highlights: f32,
  shadows: f32,
  /// How bright white became, in stops.
  white_stops: f32,
  /// Whether highlights or shadows are used.
  uses_areas: u32,
  unused: [u32; 2],
}

/// The grid of cells the areas are found on. The fields are those of `CellGrid`.
#[repr(C, align(16))]
#[derive(Clone, Copy, Pod, Zeroable)]
struct AreaGrid {
  cell_edge: u32,
  columns: u32,
  rows: u32,
  radius: u32,
}

#[repr(C, align(16))]
#[derive(Clone, Copy, Default, Pod, Zeroable)]
struct Curves {
  all_channels: CurvePlace,
  single_channels: [CurvePlace; 3],
}

#[repr(C, align(16))]
#[derive(Clone, Copy, Default, Pod, Zeroable)]
struct Color {
  /// Whether any of this is used.
  changes_color: u32,
  /// Whether the photo turns black and white. The other color settings then do nothing.
  turns_grey: u32,
  uses_mixer: u32,
  /// Where the mixer's table is: a sine, a cosine, a strength and a brightness for each hue.
  first_hue_change: u32,
  /// Where the table of the black and white mixer is: a brightness for each hue.
  first_grey_brightness: u32,
  vibrance: f32,
  saturation: f32,
  /// The hue of skin.
  skin_a: f32,
  skin_b: f32,
  unused: [u32; 3],
}

/// A turned crop's frame. The fields are those of `Frame`.
#[repr(C, align(16))]
#[derive(Clone, Copy, Default, Pod, Zeroable)]
struct TurnedFrame {
  center_x: f32,
  center_y: f32,
  sin: f32,
  cos: f32,
}

/// The weights to shrink the cropped image with. Unused if it has its finished size already.
#[repr(C, align(16))]
#[derive(Clone, Copy, Default, Pod, Zeroable)]
struct Shrinking {
  columns: WeightsPlace,
  rows: WeightsPlace,
}

/// The fields are those of `VignetteChange` and its shape.
#[repr(C, align(16))]
#[derive(Clone, Copy, Default, Pod, Zeroable)]
struct Vignette {
  is_used: u32,
  amount: f32,
  start: f32,
  end: f32,
  highlights: f32,
  center_x: f32,
  center_y: f32,
  radius_x: f32,
  radius_y: f32,
  power: f32,
  corner: f32,
  unused: u32,
}

/// The fields are those of `color_grading::Grade`.
#[repr(C, align(16))]
#[derive(Clone, Copy, Default, Pod, Zeroable)]
struct Grade {
  tint_a: f32,
  tint_b: f32,
  brightness: f32,
  unused: u32,
}

/// The fields are those of `ColorGrading`.
#[repr(C, align(16))]
#[derive(Clone, Copy, Default, Pod, Zeroable)]
struct Grading {
  shadows: Grade,
  midtones: Grade,
  highlights: Grade,
  is_used: u32,
  shadows_end: f32,
  highlights_start: f32,
  fade: f32,
}

impl Settings {
  /// Puts the tables the edits need in `tables`. `grid` is the one their areas are found on.
  pub fn new(
    photo: &PhotoPixels,
    edits: &PreparedPipeline,
    places: &ImagePlaces,
    grid: &CellGrid,
    tables: &mut Tables,
  ) -> Self {
    let screen_colors = match photo {
      PhotoPixels::Stored { colors, .. } => Some(colors),
      PhotoPixels::Converted(_) => None,
    };
    Self {
      photo: places.photo,
      cropped: places.cropped,
      finished: places.finished,
      screen_to_working_space: screen_colors.map_or_else(ColorMatrix::default, |colors| {
        pad_rows(&colors.to_working_space)
      }),
      working_space_to_display_p3: pad_rows(&working_space_to_display_p3()),
      oklab: OklabMatrices::new(),
      working_space_to_xyz: pad_rows(&LabConversion::new().to_xyz),
      restore_curve: tables.add_curve(&scene_light::INVERSE),
      finish_curve: tables.add_curve(&scene_light::FINISH),
      white_balance: map_or_unused(&edits.white_balance, WhiteBalance::new),
      tone: map_or_unused(&edits.tone, |tone| Tone::new(tone, tables)),
      areas: AreaGrid::new(grid),
      curves: map_or_unused(&edits.curves, |curves| Curves::new(curves, tables)),
      color: map_or_unused(&edits.color, |color| Color::new(&color.treatment, tables)),
      frame: map_or_unused(&edits.frame, TurnedFrame::new),
      shrinking: Shrinking::new(places, tables),
      vignette: map_or_unused(&edits.vignette, Vignette::new),
      color_grading: map_or_unused(&edits.color_grading, Grading::new),
      restores_scene_light: edits.restores_scene_light.into(),
      first_screen_light: screen_colors.map_or(0, |colors| add_screen_light(colors, tables)),
      is_stored: screen_colors.is_some().into(),
      color_step: ColorExtent::measured_step(photo.dimensions()) as u32,
    }
  }
}

/// The settings of a step, or all 0 for one that isn't used.
pub fn map_or_unused<Step, Settings: Default>(
  step: &Option<Step>,
  settings_of: impl FnOnce(&Step) -> Settings,
) -> Settings {
  step.as_ref().map(settings_of).unwrap_or_default()
}

fn pad_rows(matrix: &[[f32; 3]; 3]) -> ColorMatrix {
  matrix.map(|[red, green, blue]| [red, green, blue, 0.0])
}

fn add_screen_light(colors: &ScreenColors, tables: &mut Tables) -> u32 {
  tables.add(colors.light.iter().flat_map(|light| light.iter().copied()))
}

impl OklabMatrices {
  fn new() -> Self {
    let conversion = OklabConversion::new();
    Self {
      light_to_cones: pad_rows(&conversion.light_to_cones),
      cone_roots_to_oklab: pad_rows(&conversion.cone_roots_to_oklab),
      oklab_to_cone_roots: pad_rows(&conversion.oklab_to_cone_roots),
      cones_to_light: pad_rows(&conversion.cones_to_light),
    }
  }
}

impl WhiteBalance {
  fn new(change: &white_balance::WhiteBalanceChange) -> Self {
    Self {
      spares_blown_out: change.spares_blown_out.into(),
      ..Self::everywhere(&change.correction)
    }
  }

  /// One that also changes what is blown out.
  pub fn everywhere(correction: &[[f32; 3]; 3]) -> Self {
    Self {
      correction: pad_rows(correction),
      is_used: 1,
      ..Self::default()
    }
  }
}

impl Tone {
  pub fn new(tone: &ToneChange, tables: &mut Tables) -> Self {
    Self {
      curve: tables.add_curve(&tone.curve),
      exposure: tone.sliders.exposure,
      exposure_gain: tone.exposure_gain,
      highlights: tone.sliders.highlights,
      shadows: tone.sliders.shadows,
      white_stops: tone.sliders.white_stops(),
      uses_areas: tone.uses_areas().into(),
      unused: [0; 2],
    }
  }
}

impl AreaGrid {
  fn new(grid: &CellGrid) -> Self {
    Self {
      cell_edge: grid.cell_edge as u32,
      columns: grid.columns as u32,
      rows: grid.rows as u32,
      radius: grid.radius as u32,
    }
  }
}

impl Curves {
  fn new(curves: &CurvesChange, tables: &mut Tables) -> Self {
    Self {
      all_channels: map_or_unused(&curves.all_channels, |curve| tables.add_curve(curve)),
      single_channels: curves
        .single_channels
        .each_ref()
        .map(|curve| map_or_unused(curve, |curve| tables.add_curve(curve))),
    }
  }
}

impl Color {
  fn new(treatment: &Treatment, tables: &mut Tables) -> Self {
    let used = Self {
      changes_color: 1,
      ..Self::default()
    };
    match treatment {
      Treatment::BlackAndWhite(mixer) => Self {
        turns_grey: 1,
        first_grey_brightness: tables.add(mixer.brightness.0.iter().copied()),
        ..used
      },
      Treatment::Color(color::ColorSliders {
        mixer,
        vibrance,
        saturation,
        skin,
      }) => Self {
        uses_mixer: mixer.is_some().into(),
        first_hue_change: mixer
          .as_ref()
          .map_or(0, |mixer| add_hue_changes(&mixer.changes.0, tables)),
        vibrance: *vibrance,
        saturation: *saturation,
        skin_a: skin.a,
        skin_b: skin.b,
        ..used
      },
    }
  }
}

fn add_hue_changes(changes: &[HueChange], tables: &mut Tables) -> u32 {
  tables.add(
    changes
      .iter()
      .flat_map(|change| [change.sin, change.cos, change.strength, change.brightness]),
  )
}

impl TurnedFrame {
  fn new(frame: &Frame) -> Self {
    Self {
      center_x: frame.center_x as f32,
      center_y: frame.center_y as f32,
      sin: frame.sin as f32,
      cos: frame.cos as f32,
    }
  }
}

impl Shrinking {
  fn new(places: &ImagePlaces, tables: &mut Tables) -> Self {
    let (from, to) = (places.cropped, places.finished);
    if !places.shrinks() {
      return Self::default();
    }
    Self {
      columns: tables.add_weights(&LanczosWeights::new(from.width, to.width)),
      rows: tables.add_weights(&LanczosWeights::new(from.height, to.height)),
    }
  }
}

impl Vignette {
  fn new(vignette: &VignetteChange) -> Self {
    let shape = &vignette.shape;
    Self {
      is_used: 1,
      amount: vignette.amount,
      start: vignette.start,
      end: vignette.end,
      highlights: vignette.highlights,
      center_x: shape.center_x,
      center_y: shape.center_y,
      radius_x: shape.radius_x,
      radius_y: shape.radius_y,
      power: shape.power,
      corner: shape.corner,
      unused: 0,
    }
  }
}

impl Grade {
  fn new(grade: &color_grading::Grade) -> Self {
    Self {
      tint_a: grade.tint_a,
      tint_b: grade.tint_b,
      brightness: grade.brightness,
      unused: 0,
    }
  }
}

impl Grading {
  fn new(grading: &ColorGrading) -> Self {
    Self {
      shadows: Grade::new(&grading.shadows),
      midtones: Grade::new(&grading.midtones),
      highlights: Grade::new(&grading.highlights),
      is_used: 1,
      shadows_end: grading.shadows_end,
      highlights_start: grading.highlights_start,
      fade: grading.fade,
    }
  }
}
