//! The steps from a photo's bytes to the image Prism shows.

use crate::color::check_color;
use crate::crop::check_crop;
use crate::curves::check_curves;
use crate::encode::OutputFormat;
use crate::masks::check_masks;
use crate::prepared_pipeline::PreparedPipeline;
use crate::raw_photo::RawPhoto;
use crate::resize::{shrink_to, size_that_fits};
use crate::run_on_cpu::run_on_cpu;
use crate::tone::check_tone;
use crate::vignette::check_vignette;
use crate::white_balance::check_white_balance;
use crate::working_size::WorkingSize;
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
  check_edits(options)?;

  let working_size = WorkingSize::new(options, max_edge);
  let DecodedPhoto {
    mut image,
    as_shot_white,
  } = decode(bytes, options.half_size.unwrap_or(false), &working_size)?;
  if let Some(edge) = working_size.edge_before_edits(image.dimensions())? {
    let size = size_that_fits(image.dimensions(), edge);
    image = shrink_to(image, size)?;
  }
  let edits = PreparedPipeline::new(options, max_edge, image.dimensions(), as_shot_white)?;
  let finished = run_on_cpu(image, &edits)?;

  let (width, height) = finished.dimensions();
  Ok(RenderedPhoto {
    data: output.encode(&finished)?.into(),
    width,
    height,
    media_type: options.media_type.clone(),
  })
}

/// Checks what can be checked of the edits without the photo.
fn check_edits(options: &RenderPhotoOptions) -> Result<(), String> {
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
  Ok(())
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

/// Decodes a RAW photo with LibRaw, and any other with the decoder for its format, which can make it
/// smaller but keeps what `working_size` needs.
fn decode(
  bytes: &[u8],
  half_size: bool,
  working_size: &WorkingSize,
) -> Result<DecodedPhoto, String> {
  if standard_photo::is_never_raw(bytes) {
    return decode_standard(bytes, working_size);
  }
  // Many RAW formats are TIFFs inside, so only LibRaw can tell one from an ordinary TIFF.
  match RawPhoto::open(bytes)? {
    Some(raw) => Ok(DecodedPhoto {
      as_shot_white: raw.as_shot_white().unwrap_or(Chromaticity::D65),
      image: raw.develop(half_size)?,
    }),
    None => decode_standard(bytes, working_size),
  }
}

fn decode_standard(bytes: &[u8], working_size: &WorkingSize) -> Result<DecodedPhoto, String> {
  Ok(DecodedPhoto {
    image: standard_photo::decode(bytes, working_size)?,
    // Whatever the light was, these files hold colors made to be seen in daylight.
    as_shot_white: Chromaticity::D65,
  })
}
