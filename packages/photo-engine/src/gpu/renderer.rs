//! The process's one connection to the graphics card.

use super::edits::masks::programs::MaskPrograms;
use super::edits::programs::EditPrograms;
use super::semaphore::{Permit, Semaphore};
use super::smoke_check::check_compute;
use crate::GpuStatus;
use std::panic::catch_unwind;
use std::sync::{Arc, OnceLock};
use wgpu::{
  Adapter, AdapterInfo, Device, DeviceDescriptor, DeviceType, Instance, InstanceDescriptor, Limits,
  MemoryHints, PowerPreference, Queue, RequestAdapterOptions,
};

/// How many renders may use the card at once. Each keeps whole photos in the card's memory, which the
/// rest of the computer needs too, and a third would mostly wait for the first two.
const MOST_RENDERS: usize = 2;

/// The largest buffer to ask the card for, in bytes: 1 GiB, which holds a photo of 67 megapixels at
/// full precision. Cards that allow more would let one photo fill their memory.
const LARGEST_BUFFER: u64 = 1 << 30;

/// A pixel of four 32-bit numbers. WGSL, the language of the card's programs, lays out three the same
/// way.
const BYTES_PER_PIXEL: u64 = 16;

/// The card, or why there is none. Kept either way, so a computer without one looks only once.
static SHARED: OnceLock<Result<GpuRenderer, String>> = OnceLock::new();

/// A graphics card that is ready to run programs.
pub struct GpuRenderer {
  pub device: Device,
  pub queue: Queue,
  adapter: AdapterInfo,
  buffer_limits: BufferLimits,
  renders: Semaphore,
  /// Compiled by the first render that needs them, and kept, as that takes longer than a render.
  edit_programs: OnceLock<EditPrograms>,
  /// The same for masks, which few photos have.
  mask_programs: OnceLock<MaskPrograms>,
  /// The first thing that went wrong with the card. Once set, the process never uses the card again,
  /// so a broken driver costs one failed render rather than one for each photo.
  failure: Arc<OnceLock<String>>,
}

impl GpuRenderer {
  /// The card all renders share, started by the first call. Fails with the reason if there is none,
  /// or if it stopped working.
  pub fn shared() -> Result<&'static Self, String> {
    let renderer = SHARED.get_or_init(Self::start).as_ref()?;
    renderer.check_working()?;
    Ok(renderer)
  }

  /// Connects to the card, and has it do a small calculation, as some drivers start but don't work.
  fn start() -> Result<Self, String> {
    catch_unwind(|| {
      let renderer = Self::connect()?;
      check_compute(&renderer)?;
      Ok(renderer)
    })
    .unwrap_or_else(|_| Err("The graphics card's driver failed.".into()))
  }

  /// Connects to the computer's fastest graphics card.
  pub fn connect() -> Result<Self, String> {
    let instance = Instance::new(InstanceDescriptor {
      // Only the system's own way to reach a card is compiled in; see `Cargo.toml`.
      backends: Instance::enabled_backend_features(),
      ..InstanceDescriptor::new_without_display_handle()
    });
    let adapter = pollster::block_on(instance.request_adapter(&RequestAdapterOptions {
      power_preference: PowerPreference::HighPerformance,
      ..RequestAdapterOptions::default()
    }))
    .map_err(|error| format!("No graphics card was found. {error}"))?;
    let info = adapter.get_info();
    // Some systems imitate a card in software, which is slower than our own code for the processor.
    if info.device_type == DeviceType::Cpu {
      return Err(format!("{} is software, not a graphics card.", info.name));
    }
    let buffer_limits = BufferLimits::of(&adapter);
    let (device, queue) =
      pollster::block_on(adapter.request_device(&device_descriptor(&buffer_limits)))
        .map_err(|error| format!("{} couldn't be started. {error}", info.name))?;
    let failure = Arc::new(OnceLock::new());
    record_failures(&device, &failure);
    Ok(Self {
      device,
      queue,
      adapter: info,
      buffer_limits,
      renders: Semaphore::new(MOST_RENDERS),
      edit_programs: OnceLock::new(),
      mask_programs: OnceLock::new(),
      failure,
    })
  }

  /// Waits until fewer than `MOST_RENDERS` renders use the card. Take this before making buffers, and
  /// keep it until they are dropped.
  pub fn wait_for_turn(&self) -> Permit<'_> {
    self.renders.acquire()
  }

  /// Whether the card can hold an image of `width` × `height` pixels in one buffer, at full precision.
  /// A larger one, such as a wide panorama, is for the processor.
  pub fn can_fit_rgba32f(&self, width: u32, height: u32) -> bool {
    self.buffer_limits.can_fit_rgba32f(width, height)
  }

  /// The programs that edit photos.
  pub fn edit_programs(&self) -> Result<&EditPrograms, String> {
    let programs = self
      .edit_programs
      .get_or_init(|| EditPrograms::compile(&self.device));
    self.check_working()?;
    Ok(programs)
  }

  /// The programs that apply masks.
  pub fn mask_programs(&self) -> Result<&MaskPrograms, String> {
    let programs = self
      .mask_programs
      .get_or_init(|| MaskPrograms::compile(&self.device));
    self.check_working()?;
    Ok(programs)
  }

  /// Fails with what went wrong, if the card stopped working.
  pub fn check_working(&self) -> Result<(), String> {
    self.failure.get().cloned().map_or(Ok(()), Err)
  }

  /// Stops this process from using the card, because of `reason`.
  pub fn give_up(&self, reason: String) {
    // Only the first reason is kept, as the others follow from it.
    let _ = self.failure.set(reason);
  }

  pub fn status(&self) -> GpuStatus {
    GpuStatus {
      available: true,
      reason: None,
      backend: Some(self.adapter.backend.to_str().into()),
      adapter_name: Some(self.adapter.name.clone()),
      max_buffer_size: Some(self.buffer_limits.buffer as f64),
      max_storage_buffer_binding_size: Some(self.buffer_limits.storage_binding as f64),
    }
  }
}

/// How large the buffers that hold images can be, in bytes.
struct BufferLimits {
  /// The largest buffer.
  buffer: u64,
  /// The largest part of one that a program can use.
  storage_binding: u64,
}

impl BufferLimits {
  fn of(adapter: &Adapter) -> Self {
    let limits = adapter.limits();
    Self {
      buffer: limits.max_buffer_size.min(LARGEST_BUFFER),
      storage_binding: limits.max_storage_buffer_binding_size.min(LARGEST_BUFFER),
    }
  }

  fn can_fit_rgba32f(&self, width: u32, height: u32) -> bool {
    let bytes = (u64::from(width) * u64::from(height)).checked_mul(BYTES_PER_PIXEL);
    bytes.is_some_and(|bytes| bytes <= self.buffer.min(self.storage_binding))
  }
}

fn device_descriptor(buffer_limits: &BufferLimits) -> DeviceDescriptor<'static> {
  DeviceDescriptor {
    label: Some("photo engine"),
    required_limits: Limits {
      // The defaults, 256 MB and 128 MB, are too small for a 24-megapixel photo, which takes 384 MB.
      max_buffer_size: buffer_limits.buffer,
      max_storage_buffer_binding_size: buffer_limits.storage_binding,
      ..Limits::default()
    },
    // By default, wgpu would set aside large blocks of the card's memory for the next buffers.
    memory_hints: MemoryHints::MemoryUsage,
    ..DeviceDescriptor::default()
  }
}

/// Records in `failure` any error no one handles, and the loss of the card, such as when its driver
/// restarts or an external one is unplugged. Left alone, wgpu would panic over the first.
fn record_failures(device: &Device, failure: &Arc<OnceLock<String>>) {
  let errors = Arc::clone(failure);
  device.on_uncaptured_error(Arc::new(move |error: wgpu::Error| {
    let _ = errors.set(format!("The graphics card failed. {error}"));
  }));
  let losses = Arc::clone(failure);
  device.set_device_lost_callback(move |_, message| {
    let _ = losses.set(format!("The graphics card was lost. {message}"));
  });
}

#[cfg(test)]
mod tests {
  use super::*;
  use wgpu::{BufferDescriptor, BufferUsages};

  #[test]
  fn fits_photos_within_both_limits() {
    let limits = BufferLimits {
      buffer: LARGEST_BUFFER,
      storage_binding: LARGEST_BUFFER,
    };
    assert!(limits.can_fit_rgba32f(6000, 4000));
    assert!(limits.can_fit_rgba32f(8192, 8192));
    assert!(!limits.can_fit_rgba32f(8192, 8193));
    assert!(!limits.can_fit_rgba32f(u32::MAX, u32::MAX));
    let small_binding = BufferLimits {
      storage_binding: 128 << 20,
      ..limits
    };
    assert!(!small_binding.can_fit_rgba32f(6000, 4000));
  }

  #[test]
  fn holds_a_24_megapixel_photo() {
    let Ok(renderer) = GpuRenderer::connect() else {
      return eprintln!("Skipped: this computer has no graphics card.");
    };
    assert!(renderer.can_fit_rgba32f(6000, 4000));
    let _photo = renderer.device.create_buffer(&BufferDescriptor {
      label: None,
      size: 6000 * 4000 * BYTES_PER_PIXEL,
      usage: BufferUsages::STORAGE,
      mapped_at_creation: false,
    });
    assert_eq!(renderer.check_working(), Ok(()));
  }

  #[test]
  fn an_error_stops_the_card_for_good() {
    let Ok(renderer) = GpuRenderer::connect() else {
      return eprintln!("Skipped: this computer has no graphics card.");
    };
    assert_eq!(renderer.check_working(), Ok(()));
    // Larger than the card was asked for, which is an error.
    let _too_large = renderer.device.create_buffer(&BufferDescriptor {
      label: None,
      size: renderer.buffer_limits.buffer + 4,
      usage: BufferUsages::STORAGE,
      mapped_at_creation: false,
    });
    let first = renderer.check_working();
    assert!(first.is_err());
    renderer.give_up("A later failure.".into());
    assert_eq!(renderer.check_working(), first);
  }
}
