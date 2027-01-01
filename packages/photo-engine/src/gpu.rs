//! The graphics card (GPU), which can work on a photo's pixels much faster than the processor.
//!
//! It is only ever a help: without one that works, the processor renders everything. Nothing here
//! looks for a card until someone asks, so a render told to stay on the processor never does.

#[cfg(feature = "gpu")]
mod read_back;
#[cfg(feature = "gpu")]
mod renderer;
#[cfg(feature = "gpu")]
mod semaphore;
#[cfg(feature = "gpu")]
mod smoke_check;

use crate::GpuStatus;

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
  match find_gpu() {
    Ok(_) => Ok(()),
    Err(reason) => Err(format!("Can't render on the graphics card: {reason}")),
  }
}

#[cfg(feature = "gpu")]
fn find_gpu() -> Result<GpuStatus, String> {
  renderer::GpuRenderer::shared().map(renderer::GpuRenderer::status)
}

#[cfg(not(feature = "gpu"))]
fn find_gpu() -> Result<GpuStatus, String> {
  Err("This build of the photo engine leaves graphics cards out.".into())
}
