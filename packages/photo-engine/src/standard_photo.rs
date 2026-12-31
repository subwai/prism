//! Decodes JPEG, TIFF and PNG photos.

use crate::LinearImage;
use crate::working_space::convert_to_working_space;
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits};
use std::io::Cursor;
use tiff::ColorType;
use tiff::tags::Tag;

/// The largest photo to decode, in pixels, so a damaged file that claims to be enormous can't use up
/// the computer's memory. LibRaw has a limit of its own for RAW files.
const MAX_PIXELS: u64 = 200_000_000;

/// Whether these bytes can't be a RAW file, so LibRaw needn't look at them.
pub fn is_never_raw(bytes: &[u8]) -> bool {
  match image::guess_format(bytes) {
    Ok(ImageFormat::Jpeg | ImageFormat::Png) => true,
    Ok(ImageFormat::Tiff) => is_greyscale_tiff(bytes),
    _ => false,
  }
}

/// Whether this is an ordinary black-and-white TIFF, such as a scan. LibRaw would take it for a
/// sensor's data, as both have one value a pixel, and show it far too bright. A RAW file that starts
/// with a black-and-white thumbnail keeps its sensor data in a sub-image, which a scan doesn't have.
fn is_greyscale_tiff(bytes: &[u8]) -> bool {
  let Ok(mut decoder) = tiff::decoder::Decoder::new(Cursor::new(bytes)) else {
    return false;
  };
  let is_greyscale = matches!(
    decoder.colortype(),
    Ok(ColorType::Gray(_) | ColorType::GrayA(_))
  );
  is_greyscale && matches!(decoder.find_tag(Tag::SubIfd), Ok(None))
}

/// Decodes the photo in `bytes` into an upright image in the working space.
pub fn decode(bytes: &[u8]) -> Result<LinearImage, String> {
  let mut reader = ImageReader::new(Cursor::new(bytes))
    .with_guessed_format()
    .map_err(|error| error.to_string())?;
  // `MAX_PIXELS` below is the limit instead: the crate's own refuses a 16-bit scan of 90 megapixels.
  reader.limits(Limits::no_limits());
  let mut decoder = reader.into_decoder().map_err(cannot_decode)?;

  let (width, height) = decoder.dimensions();
  if u64::from(width) * u64::from(height) > MAX_PIXELS {
    return Err(format!(
      "A photo of {width} × {height} pixels is too large."
    ));
  }
  // Damaged metadata doesn't stop the photo from showing, as in other viewers.
  let color_profile = decoder.icc_profile().ok().flatten();
  let orientation = decoder.orientation().ok();

  let mut image = DynamicImage::from_decoder(decoder).map_err(cannot_decode)?;
  if let Some(orientation) = orientation {
    image.apply_orientation(orientation);
  }
  convert_to_working_space(image, color_profile.as_deref())
}

fn cannot_decode(error: image::ImageError) -> String {
  format!("Can't decode this photo: {error}.")
}
