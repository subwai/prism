//! Reads camera RAW files through LibRaw. This is the only module that calls `libraw_bridge.cpp`,
//! and it wraps those calls in safe Rust.

use crate::LinearImage;
use crate::bayer::BayerMosaic;
use crate::parallel_rows::{for_each_row, run_numbered_tasks};
use crate::photo_pixels::PhotoPixels;
use crate::sensor_colors::SensorColors;
use image::metadata::Orientation;
use image::{DynamicImage, ImageBuffer};
use moxcms::Matrix3d;
use std::ffi::{CStr, c_char, c_int, c_void};
use std::marker::PhantomData;
use std::mem::MaybeUninit;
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

/// The most stops a file can ask for. The field holds 1 or 2 in real files.
const MAX_BASELINE_EXPOSURE: f32 = 5.0;

const SUCCESS: c_int = 0;
/// LibRaw's `LIBRAW_FILE_UNSUPPORTED`: the bytes are not a RAW file it knows.
const FILE_UNSUPPORTED: c_int = -2;

/// Does one part of some work of LibRaw's, the one with this number.
type Task = unsafe extern "C" fn(work: *mut c_void, number: u32);

/// What the bridge says of a sensor with a Bayer pattern. It has the same fields, and explains them.
#[repr(C)]
struct RecordedMosaic {
  values: *const u16,
  stride: usize,
  width: u32,
  height: u32,
  filters: [u32; 4],
  black: [f32; 4],
  white: f32,
  white_balance: [f32; 4],
  to_pro_photo: [[f32; 3]; 3],
}

unsafe extern "C" {
  fn prism_libraw_open(
    bytes: *const u8,
    length: usize,
    run_on_threads: extern "C" fn(Task, *mut c_void, u32),
    error: *mut c_int,
  ) -> *mut c_void;
  fn prism_libraw_close(raw: *mut c_void);
  fn prism_libraw_error_message(error: c_int) -> *const c_char;
  fn prism_libraw_read_preview(
    raw: *mut c_void,
    preview: *mut *mut c_void,
    jpeg: *mut *const u8,
    length: *mut usize,
  ) -> c_int;
  fn prism_libraw_free_preview(preview: *mut c_void);
  fn prism_libraw_sensor_colors(
    raw: *const c_void,
    to_linear_srgb: *mut f32,
    white_card: *mut f32,
  ) -> bool;
  fn prism_libraw_baseline_exposure(raw: *const c_void) -> f32;
  fn prism_libraw_orientation(raw: *const c_void) -> c_int;
  fn prism_libraw_unpack(raw: *mut c_void) -> c_int;
  fn prism_libraw_read_bayer(raw: *mut c_void, mosaic: *mut RecordedMosaic) -> bool;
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
    let handle =
      unsafe { prism_libraw_open(bytes.as_ptr(), bytes.len(), run_on_threads, &mut error) };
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

  /// The sensor's colors, and the light the camera set its white balance for, which `develop` shows as
  /// white. `None` when the file doesn't say, or LibRaw doesn't know the camera's colors.
  pub fn sensor_colors(&self) -> Option<SensorColors> {
    let mut to_linear_srgb = [[0.0_f32; 3]; 3];
    let mut white_card = [0.0_f32; 3];
    // SAFETY: the handle is open, and there is room for the nine values and the three.
    let is_known = unsafe {
      prism_libraw_sensor_colors(
        self.handle,
        to_linear_srgb.as_flattened_mut().as_mut_ptr(),
        white_card.as_mut_ptr(),
      )
    };
    if !is_known {
      return None;
    }
    let to_linear_srgb = Matrix3d {
      v: to_linear_srgb.map(|row| row.map(f64::from)),
    };
    SensorColors::new(
      SRGB_TO_XYZ.mat_mul(to_linear_srgb),
      white_card.map(f64::from),
    )
  }

  /// How many stops to brighten the photo by, as the file asks for.
  pub fn baseline_exposure(&self) -> f32 {
    // SAFETY: the handle is open.
    let stops = unsafe { prism_libraw_baseline_exposure(self.handle) };
    // Damaged metadata can hold anything.
    if stops.is_finite() {
      stops.clamp(-MAX_BASELINE_EXPOSURE, MAX_BASELINE_EXPOSURE)
    } else {
      0.0
    }
  }

  /// How to turn the photo that `develop` gives upright.
  pub fn orientation(&self) -> Orientation {
    // SAFETY: the handle is open.
    let exif_orientation = unsafe { prism_libraw_orientation(self.handle) };
    u8::try_from(exif_orientation)
      .ok()
      .and_then(Orientation::from_exif)
      .unwrap_or(Orientation::NoTransforms)
  }

  /// Reads the sensor's data, for an image in the working space that lies as the sensor did, not upright.
  /// With `half_size`, that has half the width and height.
  ///
  /// Nearly all cameras have a sensor with a Bayer pattern, whose data is turned into colors later, along
  /// with the edits. LibRaw does it here for the others, such as Fujifilm's X-Trans.
  pub fn develop(mut self, half_size: bool) -> Result<PhotoPixels, String> {
    // SAFETY: the handle is open.
    check(unsafe { prism_libraw_unpack(self.handle) })?;
    match self.read_mosaic() {
      Some(mosaic) => Ok(PhotoPixels::Bayer { mosaic, half_size }),
      None => Ok(PhotoPixels::Converted(self.develop_with_libraw(half_size)?)),
    }
  }

  /// Copies what the sensor recorded inside the camera's frame, once it was read. `None` if its data is
  /// for LibRaw to develop.
  fn read_mosaic(&mut self) -> Option<BayerMosaic> {
    let mut recorded = MaybeUninit::uninit();
    // SAFETY: the handle is open, and the bridge writes every field where it says the mosaic is one.
    let recorded: RecordedMosaic = unsafe {
      if !prism_libraw_read_bayer(self.handle, recorded.as_mut_ptr()) {
        return None;
      }
      recorded.assume_init()
    };
    let (width, height) = (recorded.width as usize, recorded.height as usize);
    // SAFETY: the bridge checked that the frame lies on the sensor, and `self` keeps its data.
    let sensor = unsafe {
      std::slice::from_raw_parts(recorded.values, (height - 1) * recorded.stride + width)
    };
    let mut values = vec![0; width * height];
    for_each_row(
      &mut values,
      width,
      || (),
      |(), y, row| row.copy_from_slice(&sensor[y * recorded.stride..][..width]),
    );
    Some(BayerMosaic {
      values,
      width: recorded.width,
      height: recorded.height,
      filters: recorded.filters.map(|color| color as usize),
      black: recorded.black,
      gains: recorded
        .white_balance
        .map(|multiplier| multiplier / recorded.white),
      brightest: recorded.white_balance,
      to_working_space: recorded.to_pro_photo,
    })
  }

  /// Has LibRaw develop the sensor's data, once it was read.
  fn develop_with_libraw(self, half_size: bool) -> Result<LinearImage, String> {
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

/// Does the parts numbered from 0 to `count` of some work of LibRaw's on the shared threads.
extern "C" fn run_on_threads(task: Task, work: *mut c_void, count: u32) {
  /// The work, which the bridge makes safe to do from several threads.
  #[derive(Clone, Copy)]
  struct SharedWork(*mut c_void);
  // SAFETY: the bridge's tasks work on separate parts, and take a lock to read the file.
  unsafe impl Sync for SharedWork {}

  let work = SharedWork(work);
  run_numbered_tasks(count, |number| {
    let SharedWork(work) = &work;
    // SAFETY: the bridge keeps the work until this returns, and its tasks let no exception out.
    unsafe { task(*work, number) }
  });
}
