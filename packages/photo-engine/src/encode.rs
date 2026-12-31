//! Encodes a finished image as a WebP or JPEG tagged with its color space, Display P3.

use crate::Rgb16Image;
use crate::display_p3::display_p3_profile;
use image::codecs::jpeg::JpegEncoder;
use image::{DynamicImage, RgbImage};
use img_parts::{Bytes, DynImage, ImageICC};

const DEFAULT_QUALITY: f64 = 90.0;
/// How hard libwebp works to make the file smaller, from 0 to 6. The same as `EFFORT` in
/// `@prism/media`, whose thumbnails show beside these.
const WEBP_EFFORT: i32 = 2;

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

  pub fn encode(&self, image: Rgb16Image) -> Result<Vec<u8>, String> {
    let image = DynamicImage::ImageRgb16(image).into_rgb8();
    let encoded = match self.codec {
      Codec::Jpeg => encode_jpeg(&image, self.quality)?,
      Codec::WebP => encode_webp(&image, self.quality)?,
    };
    tag_with_display_p3(encoded)
  }
}

fn encode_jpeg(image: &RgbImage, quality: u8) -> Result<Vec<u8>, String> {
  let mut encoded = Vec::new();
  JpegEncoder::new_with_quality(&mut encoded, quality)
    .encode_image(image)
    .map_err(|error| error.to_string())?;
  Ok(encoded)
}

fn encode_webp(image: &RgbImage, quality: u8) -> Result<Vec<u8>, String> {
  let mut settings =
    webp::WebPConfig::new().map_err(|()| "libwebp doesn't have its settings.".to_string())?;
  settings.quality = f32::from(quality);
  settings.method = WEBP_EFFORT;
  webp::Encoder::from_rgb(image, image.width(), image.height())
    .encode_advanced(&settings)
    .map(|encoded| encoded.to_vec())
    // Such as a photo with an edge over 16,383 pixels, the most a WebP can have.
    .map_err(|error| format!("Can't encode this photo as WebP: {error:?}."))
}

/// Adds the Display P3 profile to an encoded image, without which it would show as sRGB.
fn tag_with_display_p3(encoded: Vec<u8>) -> Result<Vec<u8>, String> {
  let mut image = DynImage::from_bytes(encoded.into())
    .map_err(|error| error.to_string())?
    .ok_or("The encoder made neither a JPEG nor a WebP.")?;
  image.set_icc_profile(Some(Bytes::from(display_p3_profile()?)));
  Ok(image.encoder().bytes().to_vec())
}
