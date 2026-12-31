//! The steps from a photo's bytes to the image Prism shows.

use crate::crop::{check_crop, crop_and_straighten};
use crate::encode::OutputFormat;
use crate::raw_photo::RawPhoto;
use crate::resize::shrink_to_fit;
use crate::{RenderPhotoOptions, RenderedPhoto, Rgb16Image, standard_photo};

/// Renders the photo in `bytes`: decodes it upright in Display P3, crops, resizes and encodes it.
pub fn render(bytes: &[u8], options: &RenderPhotoOptions) -> Result<RenderedPhoto, String> {
  // Checked first, so a wrong option fails at once rather than after a slow decode.
  let output = OutputFormat::new(&options.media_type, options.quality)?;
  let max_edge = options.max_edge.map(check_max_edge).transpose()?;
  options.crop.as_ref().map(check_crop).transpose()?;

  let mut image = decode(bytes, options.half_size.unwrap_or(false))?;
  if let Some(crop) = &options.crop {
    image = crop_and_straighten(image, crop)?;
  }
  if let Some(max_edge) = max_edge {
    image = shrink_to_fit(image, max_edge)?;
  }
  let (width, height) = image.dimensions();
  Ok(RenderedPhoto {
    data: output.encode(image)?.into(),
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
fn decode(bytes: &[u8], half_size: bool) -> Result<Rgb16Image, String> {
  if standard_photo::is_never_raw(bytes) {
    return standard_photo::decode(bytes);
  }
  // Many RAW formats are TIFFs inside, so only LibRaw can tell one from an ordinary TIFF.
  match RawPhoto::open(bytes)? {
    Some(raw) => raw.develop(half_size),
    None => standard_photo::decode(bytes),
  }
}
