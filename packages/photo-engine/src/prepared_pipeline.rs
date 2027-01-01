//! Everything the edits of a photo need that can be worked out before its first pixel is changed:
//! matrices, curves and tables, where masks lie, and the crop's frame.
//!
//! Preparing reads the settings, and running changes the pixels. So the processor and the graphics card
//! start from the same numbers. What depends on the pixels isn't
//! here: the areas that highlights, shadows and clarity go by, and the extent of the photo's colors.
//! Each step measures those in what the steps before it made of the photo.

use crate::RenderPhotoOptions;
use crate::color::ColorChange;
use crate::color::color_grading::ColorGrading;
use crate::crop::Frame;
use crate::curves::CurvesChange;
use crate::masks::MaskChange;
use crate::resize::size_that_fits;
use crate::sensor_colors::SensorColors;
use crate::tone::{ToneChange, changes_tone};
use crate::vignette::VignetteChange;
use crate::white_balance::WhiteBalanceChange;

/// The photo the edits are for.
pub struct PhotoToEdit {
  /// The width and height in pixels it is edited at, before it is turned upright. Its decoder can leave it
  /// larger.
  pub size: (u32, u32),
  /// What its numbers stand for.
  pub light: PhotoLight,
}

/// What kind of light a decoded photo's numbers stand for.
pub enum PhotoLight {
  /// That of the scene, as a RAW file's sensor recorded it.
  Scene {
    colors: SensorColors,
    /// How many stops to brighten it by, which the file asks for.
    baseline_exposure: f32,
  },
  /// That of a finished photo, such as a JPEG.
  Finished,
}

/// The edits of one photo, in the order they are applied. One that changes nothing is `None`.
pub struct PreparedPipeline<'a> {
  /// The width and height to shrink the photo to before any of them.
  pub photo_size: (u32, u32),
  /// Whether to go back from a finished photo to the scene's light, for the two steps below.
  pub restores_scene_light: bool,
  pub white_balance: Option<WhiteBalanceChange>,
  /// Also finishes the photo, so it is there for every RAW photo, and after a change of white balance.
  pub tone: Option<ToneChange>,
  pub curves: Option<CurvesChange>,
  pub color: Option<ColorChange>,
  /// Placed on the whole photo, so they come before the crop.
  pub masks: Vec<MaskChange<'a>>,
  /// What the crop keeps.
  pub frame: Option<Frame>,
  /// The width and height of the finished image, to shrink to after the crop.
  pub finished_size: (u32, u32),
  /// Follows the frame of the finished image, so it comes after the crop.
  pub vignette: Option<VignetteChange>,
  /// Goes by how bright the vignette leaves each tone.
  pub color_grading: Option<ColorGrading>,
}

impl<'a> PreparedPipeline<'a> {
  /// Prepares the edits in `options` for `photo`. `max_edge` is the longest the finished image's longer
  /// edge can be, or `None` for any length.
  pub fn new(
    options: &'a RenderPhotoOptions,
    max_edge: Option<u32>,
    photo: &PhotoToEdit,
  ) -> Result<Self, String> {
    let photo_size = photo.size;
    let frame = options
      .crop
      .as_ref()
      .map(|crop| Frame::new(crop, photo_size))
      .transpose()?;
    let cropped_size = frame.as_ref().map_or(photo_size, Frame::cropped_size);
    let finished_size = max_edge.map_or(cropped_size, |edge| size_that_fits(cropped_size, edge));
    let (white_balance, tone) = prepare_scene_light(options, &photo.light);
    Ok(Self {
      photo_size,
      restores_scene_light: tone.is_some() && matches!(photo.light, PhotoLight::Finished),
      white_balance,
      tone,
      curves: options.curves.as_ref().and_then(CurvesChange::new),
      color: options.color.as_ref().and_then(ColorChange::new),
      masks: options
        .masks
        .iter()
        .flatten()
        .filter_map(|group| MaskChange::new(group, photo_size))
        .collect(),
      frame,
      finished_size,
      vignette: options
        .vignette
        .as_ref()
        .and_then(|vignette| VignetteChange::new(vignette, finished_size)),
      color_grading: options
        .color
        .as_ref()
        .and_then(|color| color.color_grading.as_ref())
        .and_then(ColorGrading::new),
    })
  }

  /// Whether white balance or tone change the photo. They always do for a RAW photo, which tone finishes.
  pub fn changes_scene_light(&self) -> bool {
    self.white_balance.is_some() || self.tone.is_some()
  }

  /// Whether any of the steps that change the colors of the finished photo do, leaving out its masks.
  pub fn changes_finished_colors(&self) -> bool {
    self.curves.is_some()
      || self.color.is_some()
      || self.vignette.is_some()
      || self.color_grading.is_some()
  }
}

/// Prepares the two steps that change the light of the scene.
fn prepare_scene_light(
  options: &RenderPhotoOptions,
  light: &PhotoLight,
) -> (Option<WhiteBalanceChange>, Option<ToneChange>) {
  let change_white_balance = |colors: &SensorColors| {
    let white_balance = options.white_balance.as_ref()?;
    WhiteBalanceChange::new(white_balance, colors)
  };
  let tone = options.tone.as_ref();
  match light {
    PhotoLight::Scene {
      colors,
      baseline_exposure,
    } => (
      change_white_balance(colors),
      Some(ToneChange::new(tone, *baseline_exposure)),
    ),
    PhotoLight::Finished => {
      let white_balance = change_white_balance(&SensorColors::of_finished_photo());
      let changes_light = white_balance.is_some() || tone.is_some_and(changes_tone);
      (
        white_balance,
        changes_light.then(|| ToneChange::new(tone, 0.0)),
      )
    }
  }
}
