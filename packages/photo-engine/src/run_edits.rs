//! Runs a photo's prepared edits, on the graphics card or on the processor.

use crate::display_p3::convert_to_display_p3;
use crate::gpu::run_on_gpu;
use crate::photo_pixels::PhotoPixels;
use crate::prepared_pipeline::PreparedPipeline;
use crate::render_acceleration::RenderAcceleration;
use crate::run_on_cpu::run_on_cpu;
use image::RgbImage;

/// Below this, the card gains nothing worth a turn on it. On an M3 Mac, one slider takes both equally
/// long up to about 1 megapixel, and all of them at once save 3 ms for a thumbnail, which has 0.4.
const LEAST_PIXELS_FOR_GPU: u64 = 1_000_000;
/// The same for a photo with masks. At 0.25 megapixels, both take equally long for one mask with one
/// slider, and the card takes 8 ms rather than 13 for three with six sliders each. For a thumbnail,
/// those take it 12 ms rather than 20.
const LEAST_MASKED_PIXELS_FOR_GPU: u64 = 250_000;

/// Edits `photo`, which has the size `edits` were prepared for, crops and shrinks it, and gives it in
/// Display P3. It isn't upright yet.
pub fn run_edits(
  photo: PhotoPixels,
  edits: &PreparedPipeline,
  acceleration: RenderAcceleration,
) -> Result<RgbImage, String> {
  match acceleration {
    RenderAcceleration::Gpu => return run_on_gpu(&photo, edits),
    RenderAcceleration::Auto if suits_gpu(&photo, edits) => {
      // Whatever goes wrong there, the processor can still do it.
      if let Ok(finished) = run_on_gpu(&photo, edits) {
        return Ok(finished);
      }
    }
    RenderAcceleration::Auto | RenderAcceleration::Cpu => {}
  }
  let finished = run_on_cpu(photo.into_working_space(), edits)?;
  Ok(convert_to_display_p3(&finished))
}

/// Whether the graphics card would likely be faster.
fn suits_gpu(photo: &PhotoPixels, edits: &PreparedPipeline) -> bool {
  let (width, height) = photo.dimensions();
  let pixel_count = u64::from(width) * u64::from(height);
  if !edits.masks.is_empty() {
    // A RAW photo of 24 megapixels takes up to 45 ms longer with one light mask, as its floating-point
    // numbers take a while to load, but half as long with three of six sliders each.
    return pixel_count >= LEAST_MASKED_PIXELS_FOR_GPU;
  }
  let has_slow_edits = match photo {
    PhotoPixels::Stored { .. } => edits.changes_scene_light() || edits.changes_finished_colors(),
    // Such as a RAW photo. It takes four times the memory, so loading it takes 20 to 60 ms longer for 24
    // megapixels than white balance and tone save.
    PhotoPixels::Converted(_) => edits.changes_finished_colors(),
  };
  pixel_count >= LEAST_PIXELS_FOR_GPU && has_slow_edits
}
