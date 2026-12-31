//! Encodes a finished image as a WebP or JPEG tagged with its color space, Display P3.

use crate::LinearImage;
use crate::display_p3::{convert_to_display_p3, display_p3_profile};
use crate::jpeg::encode_jpeg;
use crate::working_size::LARGEST_THUMBNAIL;
use image::RgbImage;
use img_parts::webp::WebP;
use img_parts::{Bytes, ImageICC};

const DEFAULT_QUALITY: f64 = 90.0;
/// How hard libwebp works to make a thumbnail smaller, from 0 to 6. The same as `EFFORT` in
/// `@prism/media`, whose thumbnails show beside these.
const THUMBNAIL_EFFORT: i32 = 2;
/// The same for larger images, which are made to be looked at right away. This takes 70 ms rather than
/// 110 ms for 2560 pixels, for a file about a tenth larger that looks the same.
const PREVIEW_EFFORT: i32 = 1;

enum Codec {
  Jpeg,
  WebP,
}

/// What to encode an image as.
pub struct OutputFormat {
  codec: Codec,
  /// From 1 to 100.
  quality: u8,
}

impl OutputFormat {
  pub fn new(media_type: &str, quality: Option<f64>) -> Result<Self, String> {
    let codec = match media_type {
      "image/jpeg" => Codec::Jpeg,
      "image/webp" => Codec::WebP,
      _ => return Err(format!("Can't encode a photo as {media_type}.")),
    };
    let quality = quality.unwrap_or(DEFAULT_QUALITY);
    if quality.fract() != 0.0 || !(1.0..=100.0).contains(&quality) {
      return Err(format!(
        "quality must be a whole number from 1 to 100, not {quality}."
      ));
    }
    Ok(Self {
      codec,
      quality: quality as u8,
    })
  }

  pub fn encode(&self, image: &LinearImage) -> Result<Vec<u8>, String> {
    let image = convert_to_display_p3(image);
    // Without its profile, the image would show as sRGB.
    let color_profile = display_p3_profile()?;
    match self.codec {
      Codec::Jpeg => encode_jpeg(&image, self.quality, &color_profile),
      Codec::WebP => encode_webp(&image, self.quality, color_profile),
    }
  }
}

fn encode_webp(image: &RgbImage, quality: u8, color_profile: Vec<u8>) -> Result<Vec<u8>, String> {
  let mut settings =
    webp::WebPConfig::new().map_err(|()| "libwebp doesn't have its settings.".to_string())?;
  settings.quality = f32::from(quality);
  let is_thumbnail = image.width().max(image.height()) <= LARGEST_THUMBNAIL;
  settings.method = if is_thumbnail {
    THUMBNAIL_EFFORT
  } else {
    PREVIEW_EFFORT
  };
  let encoded = webp::Encoder::from_rgb(image, image.width(), image.height())
    .encode_advanced(&settings)
    // Such as a photo with an edge over 16,383 pixels, the most a WebP can have.
    .map_err(|error| format!("Can't encode this photo as WebP: {error:?}."))?;

  // libwebp's encoder doesn't write profiles.
  let mut tagged =
    WebP::from_bytes(Bytes::copy_from_slice(&encoded)).map_err(|error| error.to_string())?;
  tagged.set_icc_profile(Some(Bytes::from(color_profile)));
  Ok(tagged.encoder().bytes().to_vec())
}
