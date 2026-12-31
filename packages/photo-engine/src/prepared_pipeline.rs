//! Everything the edits of a photo need that can be worked out before its first pixel is changed:
//! matrices, curves and tables, where masks lie, and the crop's frame.
//!
//! Preparing reads the settings, and running changes the pixels. A second way to run the edits, such
//! as on the graphics card, can then start from the same numbers. What depends on the pixels isn't
//! here: the areas that highlights, shadows and clarity go by, and the extent of the photo's colors.
//! Each step measures those in what the steps before it made of the photo.

use crate::RenderPhotoOptions;
use crate::color::ColorChange;
use crate::crop::Frame;
use crate::curves::CurvesChange;
use crate::masks::MaskChange;
use crate::resize::size_that_fits;
use crate::tone::ToneChange;
use crate::vignette::VignetteChange;
use crate::white_balance::WhiteBalanceChange;
use moxcms::Chromaticity;

/// The edits of one photo, in the order they are applied. One that changes nothing is `None`.
pub struct PreparedPipeline<'a> {
  pub white_balance: Option<WhiteBalanceChange>,
  pub tone: Option<ToneChange>,
  pub curves: Option<CurvesChange>,
  pub color: Option<ColorChange>,
  /// Placed on the whole photo, so they come before the crop.
  pub masks: Vec<MaskChange<'a>>,
  /// What the crop keeps.
  pub frame: Option<Frame>,
  /// The width and height of the finished image, to shrink to after the crop.
  pub finished_size: (u32, u32),
  /// Follows the frame of the finished image, so it comes last.
  pub vignette: Option<VignetteChange>,
}

impl<'a> PreparedPipeline<'a> {
  /// Prepares the edits in `options` for a photo of `photo_size`, its width and height in pixels, whose
  /// colors were made for a light of `as_shot_white`. `max_edge` is the longest the finished image's
  /// longer edge can be, or `None` for any length.
  pub fn new(
    options: &'a RenderPhotoOptions,
    max_edge: Option<u32>,
    photo_size: (u32, u32),
    as_shot_white: Chromaticity,
  ) -> Result<Self, String> {
    let frame = options
      .crop
      .as_ref()
      .map(|crop| Frame::new(crop, photo_size))
      .transpose()?;
    let cropped_size = frame.as_ref().map_or(photo_size, Frame::cropped_size);
    let finished_size = max_edge.map_or(cropped_size, |edge| size_that_fits(cropped_size, edge));
    Ok(Self {
      white_balance: options
        .white_balance
        .as_ref()
        .and_then(|white_balance| WhiteBalanceChange::new(white_balance, as_shot_white)),
      tone: options.tone.as_ref().and_then(ToneChange::new),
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
    })
  }
}
