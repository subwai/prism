//! The steps from a photo's bytes to the image Prism shows.

use crate::color::{apply_color, check_color};
use crate::crop::{check_crop, crop_and_straighten};
use crate::curves::{apply_curves, check_curves};
use crate::encode::OutputFormat;
use crate::masks::{apply_masks, check_masks};
use crate::raw_photo::RawPhoto;
use crate::resize::shrink_to_fit;
use crate::tone::{apply_tone, check_tone};
use crate::vignette::{apply_vignette, check_vignette};
use crate::white_balance::{apply_white_balance, check_white_balance};
use crate::{LinearImage, RenderPhotoOptions, RenderedPhoto, standard_photo};
use moxcms::Chromaticity;

/// A photo's pixels, before any adjustment.
struct DecodedPhoto {
  /// The upright photo in the working space, with the light it was taken in shown as white.
  image: LinearImage,
  /// The color of that light, as the camera judged it.
  as_shot_white: Chromaticity,
}

/// Renders the photo in `bytes`: decodes it upright, adjusts its colors, crops, resizes and encodes
/// it.
pub fn render(bytes: &[u8], options: &RenderPhotoOptions) -> Result<RenderedPhoto, String> {
  // Checked first, so a wrong option fails at once rather than after a slow decode.
  let output = OutputFormat::new(&options.media_type, options.quality)?;
  let max_edge = options.max_edge.map(check_max_edge).transpose()?;
  options.crop.as_ref().map(check_crop).transpose()?;
  options
    .white_balance
    .as_ref()
    .map(check_white_balance)
    .transpose()?;
  options.tone.as_ref().map(check_tone).transpose()?;
  options.curves.as_ref().map(check_curves).transpose()?;
  options.color.as_ref().map(check_color).transpose()?;
  options.masks.as_deref().map(check_masks).transpose()?;
  options.vignette.as_ref().map(check_vignette).transpose()?;

  let DecodedPhoto {
    mut image,
    as_shot_white,
  } = decode(bytes, options.half_size.unwrap_or(false))?;
  if let Some(white_balance) = &options.white_balance {
    apply_white_balance(&mut image, white_balance, as_shot_white);
  }
  if let Some(tone) = &options.tone {
    apply_tone(&mut image, tone);
  }
  if let Some(curves) = &options.curves {
    apply_curves(&mut image, curves);
  }
  if let Some(color) = &options.color {
    apply_color(&mut image, color);
  }
  // Before the crop, as masks are placed on the whole photo.
  if let Some(masks) = &options.masks {
    apply_masks(&mut image, masks);
  }
  if let Some(crop) = &options.crop {
    image = crop_and_straighten(image, crop)?;
  }
  if let Some(max_edge) = max_edge {
    image = shrink_to_fit(image, max_edge)?;
  }
  // Last, as it follows the frame of the finished photo rather than the photo as it was taken.
  if let Some(vignette) = &options.vignette {
    apply_vignette(&mut image, vignette);
  }
  let (width, height) = image.dimensions();
  Ok(RenderedPhoto {
    data: output.encode(&image)?.into(),
    width,
    height,
    media_type: options.media_type.clone(),
  })
}

fn check_max_edge(max_edge: f64) -> Result<u32, String> {
  if max_edge.fract() == 0.0 && (1.0..=f64::from(u32::MAX)).contains(&max_edge) {
    Ok(max_edge as u32)
  } else {
    Err(format!(
      "maxEdge must be a whole number of pixels, not {max_edge}."
    ))
  }
}

/// Decodes a RAW photo with LibRaw, and any other with the decoder for its format.
fn decode(bytes: &[u8], half_size: bool) -> Result<DecodedPhoto, String> {
  if standard_photo::is_never_raw(bytes) {
    return decode_standard(bytes);
  }
  // Many RAW formats are TIFFs inside, so only LibRaw can tell one from an ordinary TIFF.
  match RawPhoto::open(bytes)? {
    Some(raw) => Ok(DecodedPhoto {
      as_shot_white: raw.as_shot_white().unwrap_or(Chromaticity::D65),
      image: raw.develop(half_size)?,
    }),
    None => decode_standard(bytes),
  }
}

fn decode_standard(bytes: &[u8]) -> Result<DecodedPhoto, String> {
  Ok(DecodedPhoto {
    image: standard_photo::decode(bytes)?,
    // Whatever the light was, these files hold colors made to be seen in daylight.
    as_shot_white: Chromaticity::D65,
  })
}
