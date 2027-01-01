//! The graphics card (GPU), which can work on a photo's pixels much faster than the processor.
//!
//! It is only ever a help: without one that works, the processor renders everything. Nothing here
//! looks for a card until someone asks, so a render told to stay on the processor never does.

#[cfg(feature = "gpu")]
mod edits;
#[cfg(feature = "gpu")]
mod program;
#[cfg(feature = "gpu")]
mod read_back;
#[cfg(feature = "gpu")]
mod renderer;
#[cfg(feature = "gpu")]
mod semaphore;
#[cfg(feature = "gpu")]
mod smoke_check;

use crate::GpuStatus;
use crate::photo_pixels::PhotoPixels;
use crate::prepared_pipeline::PreparedPipeline;
use image::RgbImage;

/// Says whether renders can use the graphics card, and which one it is. The first call in a process
/// starts the card.
pub fn read_gpu_status() -> GpuStatus {
  find_gpu().unwrap_or_else(|reason| GpuStatus {
    available: false,
    reason: Some(reason),
    ..GpuStatus::default()
  })
}

/// Fails with the reason if renders can't use the graphics card.
pub fn check_gpu_works() -> Result<(), String> {
  find_gpu().map(|_| ()).map_err(cannot_render)
}

/// Edits `photo` on the graphics card, crops and shrinks it, and gives it in Display P3. Fails where
/// no card works, for a photo too large for its memory, and for masks, which have no programs yet.
pub fn run_on_gpu(photo: &PhotoPixels, edits: &PreparedPipeline) -> Result<RgbImage, String> {
  if !edits.masks.is_empty() {
    return Err(cannot_render(
      "it has no programs for masks yet.".to_string(),
    ));
  }
  edit_photo(photo, edits).map_err(cannot_render)
}

fn cannot_render(reason: String) -> String {
  format!("Can't render on the graphics card: {reason}")
}

#[cfg(feature = "gpu")]
fn find_gpu() -> Result<GpuStatus, String> {
  renderer::GpuRenderer::shared().map(renderer::GpuRenderer::status)
}

#[cfg(feature = "gpu")]
fn edit_photo(photo: &PhotoPixels, edits: &PreparedPipeline) -> Result<RgbImage, String> {
  use std::panic::{AssertUnwindSafe, catch_unwind};

  let renderer = renderer::GpuRenderer::shared()?;
  // Some drivers' mistakes make `wgpu` panic. The processor can still render the photo after one.
  catch_unwind(AssertUnwindSafe(|| {
    edits::edit_photo(renderer, photo, edits)
  }))
  .unwrap_or_else(|_| {
    let reason = "The graphics card's driver failed.";
    renderer.give_up(reason.into());
    Err(reason.into())
  })
}

#[cfg(not(feature = "gpu"))]
const LEFT_OUT: &str = "This build of the photo engine leaves graphics cards out.";

#[cfg(not(feature = "gpu"))]
fn find_gpu() -> Result<GpuStatus, String> {
  Err(LEFT_OUT.into())
}

#[cfg(not(feature = "gpu"))]
fn edit_photo(_photo: &PhotoPixels, _edits: &PreparedPipeline) -> Result<RgbImage, String> {
  Err(LEFT_OUT.into())
}
