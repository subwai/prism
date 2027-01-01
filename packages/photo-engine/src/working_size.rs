//! How many pixels of a photo a render needs, so that a thumbnail isn't made by editing all of a large
//! photo.
//!
//! A crop keeps only part of the photo, so the tighter it is, the larger the whole photo must stay for
//! enough pixels to be left in the crop.

use crate::RenderPhotoOptions;
use crate::adjustments::{Crop, WhiteBalanceAdjustment};
use crate::crop::cropped_size;

/// Up to this longer edge, an image counts as a thumbnail.
pub const LARGEST_THUMBNAIL: u32 = 512;
/// How much larger than the finished thumbnail a photo is edited, along each edge. The edits see
/// more detail than the thumbnail shows, so it looks like the photo edited at full size.
const THUMBNAIL_MARGIN: u32 = 2;
/// The least longer edge to edit a photo at, as the filters that find its areas need some detail.
const LEAST_EDITED_EDGE: u32 = 1024;
/// How much larger than the finished image a photo is edited for a preview. Less than for a
/// thumbnail, as a preview has plenty of detail already and each pixel costs time.
const PREVIEW_MARGIN: f64 = 1.25;
/// Shrinking a photo to more than this much of its size would take longer than it saves.
const WORTH_SHRINKING: f64 = 0.85;

/// The size a photo needs for one render.
pub struct WorkingSize<'a> {
  crop: Option<&'a Crop>,
  /// The least the longer edge of the cropped photo can be. `None` when every pixel is needed, to
  /// look at the photo up close.
  least_cropped_edge: Option<u32>,
  has_edits: bool,
}

impl<'a> WorkingSize<'a> {
  /// `max_edge` is the longer edge of the finished image, or `None` to leave it at full size.
  pub fn new(options: &'a RenderPhotoOptions, max_edge: Option<u32>) -> Self {
    let has_edits = has_edits(options);
    Self {
      crop: options.crop.as_ref(),
      least_cropped_edge: max_edge.map(|edge| if has_edits { edge_to_edit(edge) } else { edge }),
      has_edits,
    }
  }

  /// Whether a photo of this width and height still has all the pixels the render needs.
  pub fn is_large_enough(&self, size: (u32, u32)) -> bool {
    let Some(least_edge) = self.least_cropped_edge else {
      return false;
    };
    // A crop that leaves nothing is refused later, when the photo is cropped.
    self
      .cropped_edge(size)
      .is_ok_and(|cropped_edge| cropped_edge >= least_edge)
  }

  /// The longer edge to shrink a photo of this width and height to before it is edited, or `None` to
  /// leave it as it is. One without edits is shrunk once, at the end.
  pub fn edge_before_edits(&self, size: (u32, u32)) -> Result<Option<u32>, String> {
    let Some(least_edge) = self.least_cropped_edge.filter(|_| self.has_edits) else {
      return Ok(None);
    };
    let longer_edge = f64::from(size.0.max(size.1));
    let kept_by_crop = f64::from(self.cropped_edge(size)?) / longer_edge;
    let working_edge = (f64::from(least_edge) / kept_by_crop).ceil();
    Ok((working_edge < longer_edge * WORTH_SHRINKING).then_some(working_edge as u32))
  }

  /// The longer edge of what the crop leaves of a photo.
  fn cropped_edge(&self, size: (u32, u32)) -> Result<u32, String> {
    let (width, height) = match self.crop {
      Some(crop) => cropped_size(crop, size)?,
      None => size,
    };
    Ok(width.max(height))
  }
}

/// Whether the settings change the photo's colors, which takes time for each pixel.
fn has_edits(options: &RenderPhotoOptions) -> bool {
  let changes_white_balance = !matches!(
    options.white_balance,
    None | Some(WhiteBalanceAdjustment::AsShot)
  );
  changes_white_balance
    || options.tone.is_some()
    || options.curves.is_some()
    || options.color.is_some()
    || options
      .masks
      .as_ref()
      .is_some_and(|masks| !masks.is_empty())
}

/// The longer edge to edit a photo at, for an image whose longer edge will be `max_edge`.
fn edge_to_edit(max_edge: u32) -> u32 {
  if max_edge <= LARGEST_THUMBNAIL {
    (max_edge * THUMBNAIL_MARGIN).max(LEAST_EDITED_EDGE)
  } else {
    // An edge too long for a `u32` ends at the longest one.
    (f64::from(max_edge) * PREVIEW_MARGIN).ceil() as u32
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::adjustments::ToneAdjustment;

  /// The size of a photo of 24 megapixels.
  const LARGE: (u32, u32) = (6000, 4000);

  fn edited(crop: Option<Crop>) -> RenderPhotoOptions {
    let tone = ToneAdjustment {
      exposure: Some(1.0),
      contrast: None,
      highlights: None,
      shadows: None,
      whites: None,
      blacks: None,
    };
    RenderPhotoOptions {
      tone: Some(tone),
      ..unedited(crop)
    }
  }

  fn unedited(crop: Option<Crop>) -> RenderPhotoOptions {
    RenderPhotoOptions {
      half_size: None,
      white_balance: Some(WhiteBalanceAdjustment::AsShot),
      tone: None,
      curves: None,
      color: None,
      masks: None,
      crop,
      vignette: None,
      max_edge: None,
      media_type: "image/webp".into(),
      quality: None,
      acceleration: None,
    }
  }

  fn crop([left, top, right, bottom]: [f64; 4], angle: f64) -> Option<Crop> {
    Some(Crop {
      top,
      left,
      bottom,
      right,
      angle,
    })
  }

  fn edge_before_edits(
    options: &RenderPhotoOptions,
    max_edge: Option<u32>,
    size: (u32, u32),
  ) -> Option<u32> {
    WorkingSize::new(options, max_edge)
      .edge_before_edits(size)
      .unwrap()
  }

  #[test]
  fn shrinks_an_edited_photo_to_a_little_more_than_the_image_needs() {
    let options = edited(None);
    assert_eq!(edge_before_edits(&options, Some(384), LARGE), Some(1024));
    assert_eq!(edge_before_edits(&options, Some(512), LARGE), Some(1024));
    assert_eq!(edge_before_edits(&options, Some(2560), LARGE), Some(3200));
  }

  #[test]
  fn keeps_enough_pixels_for_a_tight_crop() {
    // A quarter of the photo along each edge.
    let options = edited(crop([0.5, 0.5, 0.75, 0.75], 0.0));
    assert_eq!(edge_before_edits(&options, Some(384), LARGE), Some(4096));
    assert_eq!(edge_before_edits(&options, Some(2560), LARGE), None);
  }

  #[test]
  fn measures_a_turned_crop_by_its_own_frame() {
    // Turned this far, the frame's top left corner lies right of its bottom right one, though the
    // frame is 1000 × 2000 pixels: a third of the photo's longer edge.
    let (sin, cos) = 40_f64.to_radians().sin_cos();
    let across = (1000.0 * cos - 2000.0 * sin) / 6000.0;
    let down = (1000.0 * sin + 2000.0 * cos) / 4000.0;
    let corners = [
      0.5 - across / 2.0,
      0.5 - down / 2.0,
      0.5 + across / 2.0,
      0.5 + down / 2.0,
    ];
    assert!(corners[0] > corners[2]);
    let options = edited(crop(corners, 40.0));
    assert_eq!(edge_before_edits(&options, Some(384), LARGE), Some(3072));

    // A wide frame turned the other way, whose top left corner lies below its bottom right one.
    let (sin, cos) = (-40_f64).to_radians().sin_cos();
    let across = (3000.0 * cos - 500.0 * sin) / 6000.0;
    let down = (3000.0 * sin + 500.0 * cos) / 4000.0;
    let corners = [
      0.5 - across / 2.0,
      0.5 - down / 2.0,
      0.5 + across / 2.0,
      0.5 + down / 2.0,
    ];
    assert!(corners[1] > corners[3]);
    let options = edited(crop(corners, -40.0));
    assert_eq!(edge_before_edits(&options, Some(384), LARGE), Some(2048));
  }

  #[test]
  fn leaves_a_photo_that_is_already_small() {
    let options = edited(None);
    // A RAW photo developed at half its size, for a preview.
    assert_eq!(edge_before_edits(&options, Some(2560), (3000, 2000)), None);
    // Just more than 85% of the photo's size.
    assert_eq!(edge_before_edits(&options, Some(384), (1200, 800)), None);
  }

  #[test]
  fn needs_every_pixel_at_full_size() {
    let options = edited(crop([0.1, 0.1, 0.9, 0.9], 0.0));
    assert_eq!(edge_before_edits(&options, None, LARGE), None);
    assert!(!WorkingSize::new(&options, None).is_large_enough(LARGE));
  }

  #[test]
  fn needs_only_the_finished_size_without_edits() {
    let whole = unedited(None);
    let size = WorkingSize::new(&whole, Some(384));
    assert_eq!(size.edge_before_edits(LARGE), Ok(None));
    assert!(size.is_large_enough((384, 256)));
    assert!(!size.is_large_enough((383, 256)));

    let tight = unedited(crop([0.0, 0.0, 0.25, 0.25], 0.0));
    let size = WorkingSize::new(&tight, Some(384));
    assert!(size.is_large_enough((1536, 1024)));
    assert!(!size.is_large_enough((1500, 1000)));
  }
}
