//! Encodes a JPEG quickly, with its ICC profile.

use super::libjpeg_errors::{catch_libjpeg_error, unwinding_errors};
use image::RgbImage;
use mozjpeg_sys::{
  JCP_FASTEST, JCS_RGB, JINT_COMPRESS_PROFILE, boolean, jpeg_c_set_int_param, jpeg_compress_struct,
  jpeg_create_compress, jpeg_destroy_compress, jpeg_finish_compress, jpeg_mem_dest,
  jpeg_set_defaults, jpeg_set_quality, jpeg_start_compress, jpeg_write_icc_profile,
  jpeg_write_scanlines,
};
use std::ffi::{c_int, c_uint};
use std::ptr;

const TRUE: boolean = 1;
/// Red, green and blue.
const CHANNELS: usize = 3;

/// Encodes `image` at a `quality` from 1 to 100, tagged with `color_profile`, an ICC profile.
pub fn encode_jpeg(image: &RgbImage, quality: u8, color_profile: &[u8]) -> Result<Vec<u8>, String> {
  let mut errors = unwinding_errors();
  // Where libjpeg says its result is. Declared first, as `encoder` points to them until it's dropped.
  let (mut encoded, mut length) = (ptr::null_mut(), 0);
  // SAFETY: all of the struct's fields can be 0, which is how libjpeg wants it.
  let mut encoder = Encoder(unsafe { std::mem::zeroed() });
  let info = &mut encoder.0;
  info.common.err = &mut errors;

  // SAFETY: the variables above outlive `encoder`, the calls are in the order libjpeg asks for, and
  // each row holds the `image_width` pixels it is told about.
  catch_libjpeg_error(|| unsafe {
    jpeg_create_compress(info);
    jpeg_mem_dest(info, &mut encoded, &mut length);
    // MozJPEG otherwise searches for the smallest file, which takes many times as long.
    jpeg_c_set_int_param(info, JINT_COMPRESS_PROFILE, JCP_FASTEST as c_int);
    info.image_width = image.width();
    info.image_height = image.height();
    info.input_components = CHANNELS as c_int;
    info.in_color_space = JCS_RGB;
    jpeg_set_defaults(info);
    jpeg_set_quality(info, c_int::from(quality), TRUE);
    keep_full_color_detail(info);

    jpeg_start_compress(info, TRUE);
    jpeg_write_icc_profile(info, color_profile.as_ptr(), color_profile.len() as c_uint);
    for row in image.chunks_exact(image.width() as usize * CHANNELS) {
      jpeg_write_scanlines(info, &row.as_ptr(), 1);
    }
    jpeg_finish_compress(info);
    // Not freed when libjpeg gives up before this point, as `encoded` isn't kept up to date until
    // then. It only does for an image too large for a JPEG, or without any memory left.
    let result = std::slice::from_raw_parts(encoded, length as usize).to_vec();
    libc::free(encoded.cast());
    Ok(result)
  })
}

/// Frees what libjpeg allocated for itself, also when it gave up halfway.
struct Encoder(jpeg_compress_struct);

impl Drop for Encoder {
  fn drop(&mut self) {
    // SAFETY: this also accepts a struct that is still all 0.
    unsafe { jpeg_destroy_compress(&mut self.0) }
  }
}

/// Stores the colors at the full size. By default a JPEG has them at half its width and height, which
/// blurs the edges of strong colors, and these are for looking at up close.
///
/// # Safety
/// `jpeg_set_defaults` must have been called.
unsafe fn keep_full_color_detail(info: &mut jpeg_compress_struct) {
  // SAFETY: there is one entry for each component.
  let components =
    unsafe { std::slice::from_raw_parts_mut(info.comp_info, info.num_components as usize) };
  for component in components {
    component.h_samp_factor = 1;
    component.v_samp_factor = 1;
  }
}
