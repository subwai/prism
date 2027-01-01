//! How large the images of a render are, and where the cropped one lies.

use crate::crop::Frame;
use crate::prepared_pipeline::PreparedPipeline;
use bytemuck::{Pod, Zeroable};

/// Where an image lies in a buffer of pixels.
#[repr(C, align(16))]
#[derive(Clone, Copy, Pod, Zeroable)]
pub struct ImagePlace {
  /// The place of its top left pixel.
  first: u32,
  /// How many pixels further the row below starts.
  stride: u32,
  pub width: u32,
  pub height: u32,
}

impl ImagePlace {
  /// An image that fills its buffer.
  pub fn whole((width, height): (u32, u32)) -> Self {
    Self {
      first: 0,
      stride: width,
      width,
      height,
    }
  }

  pub fn pixel_count(&self) -> u32 {
    self.width * self.height
  }

  pub fn has_size_of(&self, other: &Self) -> bool {
    (self.width, self.height) == (other.width, other.height)
  }
}

/// Each image of a render.
pub struct ImagePlaces {
  /// The photo as it was decoded.
  pub decoded: ImagePlace,
  /// The whole photo at the size it is edited at.
  pub photo: ImagePlace,
  /// What the crop keeps. Unless the crop is turned, it is a part of the photo and stays there.
  pub cropped: ImagePlace,
  /// The finished image.
  pub finished: ImagePlace,
  /// Whether the crop is turned, to straighten the photo.
  pub is_turned: bool,
}

impl ImagePlaces {
  /// For a photo that was decoded at a width and height.
  pub fn new(decoded_size: (u32, u32), edits: &PreparedPipeline) -> Self {
    let photo = ImagePlace::whole(edits.photo_size);
    let turned_frame = edits.frame.as_ref().filter(|frame| frame.is_turned());
    Self {
      decoded: ImagePlace::whole(decoded_size),
      photo,
      cropped: match (&edits.frame, turned_frame) {
        (_, Some(frame)) => ImagePlace::whole(frame.cropped_size()),
        (Some(frame), None) => cut_out(&photo, frame),
        (None, None) => photo,
      },
      finished: ImagePlace::whole(edits.finished_size),
      is_turned: turned_frame.is_some(),
    }
  }
}

/// Where a frame that isn't turned lies in the photo.
fn cut_out(photo: &ImagePlace, frame: &Frame) -> ImagePlace {
  let ((left, width), (top, height)) = (frame.columns(), frame.rows());
  ImagePlace {
    first: top * photo.stride + left,
    width,
    height,
    ..*photo
  }
}
