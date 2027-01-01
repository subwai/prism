//! The pixels of a decoded photo, before any edit.

use crate::LinearImage;
use crate::bayer::BayerMosaic;
use crate::bayer::demosaic::{demosaic, demosaic_at_half_size};
use crate::screen_colors::ScreenColors;
use image::RgbImage;

/// A decoded photo, not turned upright yet.
pub enum PhotoPixels {
  /// In the working space.
  Converted(LinearImage),
  /// As its file stores it, with 8 bits a channel. Whatever runs the edits converts it, as the graphics
  /// card does that faster, and a photo takes a quarter of the memory on its way there.
  Stored {
    image: RgbImage,
    colors: ScreenColors,
  },
  /// As a RAW photo's sensor recorded it, with one color a pixel. Whatever runs the edits finds the other
  /// two, for the same reasons.
  Bayer {
    mosaic: BayerMosaic,
    /// Whether to make one pixel of every 2 × 2, which is quicker.
    half_size: bool,
  },
}

impl PhotoPixels {
  /// The width and height of the photo.
  pub fn dimensions(&self) -> (u32, u32) {
    match self {
      Self::Converted(image) => image.dimensions(),
      Self::Stored { image, .. } => image.dimensions(),
      Self::Bayer { mosaic, half_size } => mosaic.developed_size(*half_size),
    }
  }

  /// The photo in the working space.
  pub fn into_working_space(self) -> LinearImage {
    match self {
      Self::Converted(image) => image,
      Self::Stored { image, colors } => colors.convert(&image),
      Self::Bayer {
        mosaic,
        half_size: true,
      } => demosaic_at_half_size(&mosaic),
      Self::Bayer { mosaic, .. } => demosaic(&mosaic),
    }
  }
}
