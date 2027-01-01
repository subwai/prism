//! The pixels of a decoded photo, before any edit.

use crate::LinearImage;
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
}

impl PhotoPixels {
  /// The width and height.
  pub fn dimensions(&self) -> (u32, u32) {
    match self {
      Self::Converted(image) => image.dimensions(),
      Self::Stored { image, .. } => image.dimensions(),
    }
  }

  /// The photo in the working space.
  pub fn into_working_space(self) -> LinearImage {
    match self {
      Self::Converted(image) => image,
      Self::Stored { image, colors } => colors.convert(&image),
    }
  }
}
