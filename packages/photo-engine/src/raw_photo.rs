//! Reads camera RAW files through LibRaw. This is the only module that calls `libraw_bridge.cpp`,
//! and it wraps those calls in safe Rust.

use crate::Rgb16Image;
use image::{DynamicImage, ImageBuffer};
use std::ffi::{CStr, c_char, c_int, c_void};
use std::marker::PhantomData;
use std::ptr;

// Not called from Rust: naming the crates is what links libjpeg and zlib, which LibRaw calls.
use libz_sys as _;
use mozjpeg_sys as _;

const SUCCESS: c_int = 0;
/// LibRaw's `LIBRAW_FILE_UNSUPPORTED`: the bytes are not a RAW file it knows.
const FILE_UNSUPPORTED: c_int = -2;

unsafe extern "C" {
  fn prism_libraw_open(bytes: *const u8, length: usize, error: *mut c_int) -> *mut c_void;
  fn prism_libraw_close(raw: *mut c_void);
  fn prism_libraw_error_message(error: c_int) -> *const c_char;
  fn prism_libraw_read_preview(
    raw: *mut c_void,
    preview: *mut *mut c_void,
    jpeg: *mut *const u8,
    length: *mut usize,
  ) -> c_int;
  fn prism_libraw_free_preview(preview: *mut c_void);
  fn prism_libraw_develop(
    raw: *mut c_void,
    half_size: bool,
    width: *mut u32,
    height: *mut u32,
    channels: *mut u32,
  ) -> c_int;
  fn prism_libraw_copy_pixels(raw: *mut c_void, pixels: *mut u16, row_bytes: usize) -> c_int;
}

/// An open RAW file, closed when dropped. LibRaw reads from the file's bytes until then.
pub struct RawPhoto<'bytes> {
  handle: *mut c_void,
  bytes: PhantomData<&'bytes [u8]>,
}

impl Drop for RawPhoto<'_> {
  fn drop(&mut self) {
    // SAFETY: `open` made the handle, and nothing uses it after this.
    unsafe { prism_libraw_close(self.handle) }
  }
}

impl<'bytes> RawPhoto<'bytes> {
  /// Opens the RAW file in `bytes`, or gives `None` when they are not a RAW file LibRaw knows.
  pub fn open(bytes: &'bytes [u8]) -> Result<Option<Self>, String> {
    let mut error = SUCCESS;
    // SAFETY: the bytes outlive the handle, by this type's lifetime.
    let handle = unsafe { prism_libraw_open(bytes.as_ptr(), bytes.len(), &mut error) };
    if error == FILE_UNSUPPORTED {
      return Ok(None);
    }
    check(error)?;
    Ok(Some(Self {
      handle,
      bytes: PhantomData,
    }))
  }

  /// The largest JPEG the camera embedded, or `None` when there is none.
  pub fn preview(&mut self) -> Result<Option<Vec<u8>>, String> {
    let mut preview = ptr::null_mut();
    let mut jpeg = ptr::null();
    let mut length = 0;
    // SAFETY: the handle is open, and the other pointers are to the variables above.
    check(unsafe { prism_libraw_read_preview(self.handle, &mut preview, &mut jpeg, &mut length) })?;
    if preview.is_null() {
      return Ok(None);
    }
    // SAFETY: a preview that isn't null owns `length` bytes at `jpeg` until it is freed below.
    let bytes = unsafe { std::slice::from_raw_parts(jpeg, length) }.to_vec();
    unsafe { prism_libraw_free_preview(preview) };
    Ok(Some(bytes))
  }

  /// Develops the sensor's data into an upright Display P3 image, at half its width and height
  /// with `half_size`, which takes about a third of the time.
  pub fn develop(self, half_size: bool) -> Result<Rgb16Image, String> {
    let (mut width, mut height, mut channels) = (0, 0, 0);
    // SAFETY: the handle is open, and the other pointers are to the variables above.
    check(unsafe {
      prism_libraw_develop(
        self.handle,
        half_size,
        &mut width,
        &mut height,
        &mut channels,
      )
    })?;
    let row_length = width as usize * channels as usize;
    let mut pixels = vec![0_u16; row_length * height as usize];
    // SAFETY: `pixels` has room for `height` rows of `row_length` values.
    check(unsafe {
      prism_libraw_copy_pixels(
        self.handle,
        pixels.as_mut_ptr(),
        row_length * size_of::<u16>(),
      )
    })?;
    match channels {
      3 => ImageBuffer::from_raw(width, height, pixels),
      // A black-and-white camera's photo.
      1 => ImageBuffer::from_raw(width, height, pixels)
        .map(|grey| DynamicImage::ImageLuma16(grey).into_rgb16()),
      _ => None,
    }
    .ok_or_else(|| format!("LibRaw gave a photo with {channels} color channels."))
  }
}

/// Turns a LibRaw error code into its words.
fn check(error: c_int) -> Result<(), String> {
  if error == SUCCESS {
    return Ok(());
  }
  // SAFETY: LibRaw gives a constant string for every code, also those it doesn't know.
  let message = unsafe { CStr::from_ptr(prism_libraw_error_message(error)) };
  Err(format!(
    "LibRaw can't read this RAW photo: {}.",
    message.to_string_lossy()
  ))
}
