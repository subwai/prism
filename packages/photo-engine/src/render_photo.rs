//! The steps from a photo's bytes to the image Prism shows.

use crate::color::check_color;
use crate::crop::check_crop;
use crate::curves::check_curves;
use crate::display_p3::convert_to_display_p3;
use crate::encode::OutputFormat;
use crate::gpu::check_gpu_works;
use crate::masks::check_masks;
use crate::prepared_pipeline::{PhotoLight, PhotoToEdit, PreparedPipeline};
use crate::raw_photo::RawPhoto;
use crate::render_acceleration::RenderAcceleration;
use crate::resize::{shrink_to, size_that_fits};
use crate::run_on_cpu::run_on_cpu;
use crate::sensor_colors::SensorColors;
use crate::tone::check_tone;
use crate::vignette::check_vignette;
use crate::white_balance::check_white_balance;
use crate::working_size::WorkingSize;
use crate::{LinearImage, RenderPhotoOptions, RenderedPhoto, standard_photo};
use image::metadata::Orientation;
use image::{DynamicImage, RgbImage};

/// A photo's pixels, before any adjustment.
struct DecodedPhoto {
  /// The photo in the working space, with the light it was taken in shown as white. It lies as it is
  /// stored, not turned upright yet.
  image: LinearImage,
  /// How to turn it upright.
  orientation: Orientation,
  light: PhotoLight,
}

/// Renders the photo in `bytes`: decodes it, adjusts its colors, crops, resizes, turns it upright and
/// encodes it.
///
/// Lightroom measures crops and masks on the photo as it is stored, so it is turned only at the end.
pub fn render(bytes: &[u8], options: &RenderPhotoOptions) -> Result<RenderedPhoto, String> {
  // Checked first, so a wrong option fails at once rather than after a slow decode.
  let output = OutputFormat::new(&options.media_type, options.quality)?;
  let max_edge = options.max_edge.map(check_max_edge).transpose()?;
  check_edits(options)?;
  let acceleration = RenderAcceleration::new(options.acceleration.as_deref())?;
  if acceleration == RenderAcceleration::Gpu {
    check_gpu_works()?;
  }

  let working_size = WorkingSize::new(options, max_edge);
  let DecodedPhoto {
    mut image,
    orientation,
    light,
  } = decode(bytes, options.half_size.unwrap_or(false), &working_size)?;
  if let Some(edge) = working_size.edge_before_edits(image.dimensions())? {
    let size = size_that_fits(image.dimensions(), edge);
    image = shrink_to(image, size)?;
  }
  let photo = PhotoToEdit {
    size: image.dimensions(),
    light,
  };
  let edits = PreparedPipeline::new(options, max_edge, &photo)?;
  // The processor runs the edits whatever `acceleration` says, until they can run on the graphics card.
  // That is piece B2 of the plan for speeding up the engine: `run_on_gpu` goes here, for `Gpu`, and for
  // `Auto` where a card works and the photo fits in its memory.
  let finished = run_on_cpu(image, &edits)?;
  let finished = turn_upright(convert_to_display_p3(&finished), orientation);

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

fn turn_upright(image: RgbImage, orientation: Orientation) -> RgbImage {
  let mut image = DynamicImage::ImageRgb8(image);
  image.apply_orientation(orientation);
  image.into_rgb8()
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
      orientation: raw.orientation(),
      light: PhotoLight::Scene {
        // A file that doesn't say was developed for daylight.
        colors: raw
          .sensor_colors()
          .unwrap_or_else(SensorColors::of_finished_photo),
        baseline_exposure: raw.baseline_exposure(),
      },
      image: raw.develop(half_size)?,
    }),
    None => decode_standard(bytes, working_size),
  }
}

fn decode_standard(bytes: &[u8], working_size: &WorkingSize) -> Result<DecodedPhoto, String> {
  let (image, orientation) = standard_photo::decode(bytes, working_size)?;
  Ok(DecodedPhoto {
    image,
    orientation,
    light: PhotoLight::Finished,
  })
}
