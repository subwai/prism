//! Makes the buffers a render's programs read and write.

use super::image_places::ImagePlace;
use bytemuck::{Pod, bytes_of, cast_slice};
use wgpu::util::{BufferInitDescriptor, DeviceExt};
use wgpu::{
  Buffer, BufferDescriptor, BufferSize, BufferUsages, COPY_BUFFER_ALIGNMENT, Device, Queue,
};

/// A pixel while the edits run: red, green, blue and one unused number, as the card reads three numbers
/// no faster than four.
const BYTES_PER_PIXEL: u64 = size_of::<[f32; 4]>() as u64;

/// A buffer for programs to write to, of a size in bytes.
pub fn make_buffer(device: &Device, size: u64) -> Buffer {
  device.create_buffer(&BufferDescriptor {
    label: None,
    size,
    usage: BufferUsages::STORAGE | BufferUsages::COPY_SRC,
    mapped_at_creation: false,
  })
}

/// Room for an image that fills its buffer.
pub fn make_image(device: &Device, place: &ImagePlace) -> Buffer {
  make_buffer(device, u64::from(place.pixel_count()) * BYTES_PER_PIXEL)
}

/// Loads a photo's pixels for programs to read.
pub fn load_pixels(device: &Device, queue: &Queue, pixels: &[u8]) -> Result<Buffer, String> {
  // The card copies only whole numbers of 4 bytes.
  let size = (pixels.len() as u64).next_multiple_of(COPY_BUFFER_ALIGNMENT);
  let buffer = device.create_buffer(&BufferDescriptor {
    label: None,
    size,
    usage: BufferUsages::STORAGE | BufferUsages::COPY_DST,
    mapped_at_creation: false,
  });
  let mut memory = BufferSize::new(size)
    .and_then(|size| queue.write_buffer_with(&buffer, 0, size))
    .ok_or("The graphics card has no room for the photo.")?;
  memory.slice(..pixels.len()).copy_from_slice(pixels);
  drop(memory);
  Ok(buffer)
}

/// Room for a few settings that one program works out and others read.
pub fn make_settings<Settings>(device: &Device) -> Buffer {
  device.create_buffer(&BufferDescriptor {
    label: None,
    size: size_of::<Settings>() as u64,
    usage: BufferUsages::STORAGE | BufferUsages::UNIFORM,
    mapped_at_creation: false,
  })
}

/// Loads numbers for programs to read.
pub fn load_numbers<Number: Pod>(device: &Device, numbers: &[Number]) -> Buffer {
  if numbers.is_empty() {
    // Programs can't be given an empty buffer, even if they never read it.
    return make_buffer(device, size_of::<Number>() as u64);
  }
  device.create_buffer_init(&BufferInitDescriptor {
    label: None,
    contents: cast_slice(numbers),
    usage: BufferUsages::STORAGE,
  })
}

/// Loads a few settings. Programs read those faster than they do the other buffers.
pub fn load_settings(device: &Device, settings: &impl Pod) -> Buffer {
  device.create_buffer_init(&BufferInitDescriptor {
    label: None,
    contents: bytes_of(settings),
    usage: BufferUsages::UNIFORM,
  })
}
