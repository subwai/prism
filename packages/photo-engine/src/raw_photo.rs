//! Reads camera RAW files through LibRaw. This is the only module that calls `libraw_bridge.cpp`,
//! and it wraps those calls in safe Rust.

use crate::LinearImage;
use image::{DynamicImage, ImageBuffer};
use moxcms::{Chromaticity, Matrix3d, Vector3d, Xyz};
use std::ffi::{CStr, c_char, c_int, c_void};
use std::marker::PhantomData;
use std::ptr;

// Not called from Rust: naming the crate is what links zlib, which LibRaw calls. It also calls
// libjpeg, which the `jpeg` module links.
use libz_sys as _;

/// From linear sRGB to CIE XYZ, the space colors are measured in, both with daylight as their white.
const SRGB_TO_XYZ: Matrix3d = Matrix3d {
  v: [
    [0.412_456_4, 0.357_576_1, 0.180_437_5],
    [0.212_672_9, 0.715_152_2, 0.072_175],
    [0.019_333_9, 0.119_192, 0.950_304_1],
  ],
};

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
  fn prism_libraw_as_shot_white(raw: *const c_void, linear_srgb: *mut f32) -> bool;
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

  /// The color of the light the camera set its white balance for, which `develop` shows as white.
  /// `None` when the file doesn't say, or LibRaw doesn't know the camera's colors.
  pub fn as_shot_white(&self) -> Option<Chromaticity> {
    let mut linear_srgb = [0.0_f32; 3];
    // SAFETY: the handle is open, and `linear_srgb` has room for the three values.
    if !unsafe { prism_libraw_as_shot_white(self.handle, linear_srgb.as_mut_ptr()) } {
      return None;
    }
    let [x, y, z] = SRGB_TO_XYZ
      .mul_vector(Vector3d {
        v: linear_srgb.map(f64::from),
      })
      .v;
    // Damaged metadata can name a light no eye could see.
    let is_visible = [x, y, z]
      .iter()
      .all(|value| value.is_finite() && *value > 0.0);
    if !is_visible {
      return None;
    }
    Chromaticity::try_from(Xyz::new(x as f32, y as f32, z as f32)).ok()
  }

  /// Develops the sensor's data into an upright image in the working space, at half its width and
  /// height with `half_size`, which takes about a third of the time.
  pub fn develop(self, half_size: bool) -> Result<LinearImage, String> {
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
    // Frees LibRaw's own copy of the image before the next one is made.
    drop(self);
    match channels {
      3 => ImageBuffer::from_raw(width, height, pixels).map(DynamicImage::ImageRgb16),
      // A black-and-white camera's photo.
      1 => ImageBuffer::from_raw(width, height, pixels).map(DynamicImage::ImageLuma16),
      _ => None,
    }
    .map(DynamicImage::into_rgb32f)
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
