//! Decodes a JPEG straight to a smaller size.
//!
//! A JPEG stores each block of 8 × 8 pixels as a sum of patterns, from coarse to fine. Leaving out the
//! fine ones gives the block at 1 × 1 up to 7 × 7 pixels instead, without ever making the full photo.
//! Its colors come out as if it had been shrunk well.

use super::libjpeg_errors::{catch_libjpeg_error, unwinding_errors};
use image::metadata::Orientation;
use image::{DynamicImage, GrayImage, RgbImage};
use mozjpeg_sys::{
  J_COLOR_SPACE, JCS_GRAYSCALE, JCS_RGB, JCS_YCbCr, boolean, jpeg_create_decompress,
  jpeg_decompress_struct, jpeg_destroy_decompress, jpeg_mem_src, jpeg_read_header,
  jpeg_read_icc_profile, jpeg_read_scanlines, jpeg_save_markers, jpeg_start_decompress,
};
use std::ffi::{c_int, c_uint, c_ulong};
use std::ptr;

const TRUE: boolean = 1;
/// The marker of the part of the file that holds its EXIF metadata, and what that part starts with.
const EXIF_MARKER: c_int = 0xE1;
const EXIF_START: &[u8] = b"Exif\0\0";
/// The marker of the parts that hold its ICC profile. One part holds 64 KB, so there can be many.
const ICC_MARKER: c_int = 0xE2;
/// The most a part can hold.
const MAX_MARKER_LENGTH: c_uint = 0xFFFF;
/// The width and height of a block, in pixels.
const FULL_BLOCK: u32 = 8;

/// A decoded JPEG, as it is stored: not turned upright yet.
pub struct JpegPhoto {
  pub image: DynamicImage,
  /// How to turn it upright, if the file says.
  pub orientation: Option<Orientation>,
  pub color_profile: Option<Vec<u8>>,
}

/// Decodes the JPEG in `bytes` at the smallest size that `is_large_enough` accepts. It is asked about
/// the width and height of the photo turned upright, before any pixel is decoded. `None` if only the
/// full size will do: the `image` crate decodes that as fast as libjpeg with its assembly, and twice as
/// fast as without it, as on Intel processors.
///
/// Fails for files with more than `max_pixels`, and those that hold CMYK, the colors of printing inks.
pub fn decode_smaller_jpeg(
  bytes: &[u8],
  max_pixels: u64,
  is_large_enough: impl Fn((u32, u32)) -> bool,
) -> Result<Option<JpegPhoto>, String> {
  let mut errors = unwinding_errors();
  // SAFETY: all of the struct's fields can be 0, which is how libjpeg wants it.
  let mut decoder = Decoder(unsafe { std::mem::zeroed() });
  let info = &mut decoder.0;
  info.common.err = &mut errors;

  // SAFETY: `errors` and `bytes` outlive `decoder`, and the calls are in the order libjpeg asks for.
  catch_libjpeg_error(|| unsafe {
    jpeg_create_decompress(info);
    jpeg_mem_src(info, bytes.as_ptr(), bytes.len() as c_ulong);
    jpeg_save_markers(info, EXIF_MARKER, MAX_MARKER_LENGTH);
    jpeg_save_markers(info, ICC_MARKER, MAX_MARKER_LENGTH);
    jpeg_read_header(info, TRUE);

    let full_size = (info.image_width, info.image_height);
    if u64::from(full_size.0) * u64::from(full_size.1) > max_pixels {
      return Err("The JPEG is too large.".into());
    }
    info.out_color_space = output_colors(info.jpeg_color_space)?;
    let orientation = read_orientation(info);
    let Some(block) = smallest_block(full_size, orientation, is_large_enough) else {
      return Ok(None);
    };
    info.scale_num = block;
    info.scale_denom = FULL_BLOCK;
    Ok(Some(JpegPhoto {
      orientation,
      color_profile: read_color_profile(info),
      image: read_pixels(info)?,
    }))
  })
}

/// Frees what libjpeg allocated, also when it gave up halfway.
struct Decoder(jpeg_decompress_struct);

impl Drop for Decoder {
  fn drop(&mut self) {
    // SAFETY: this also accepts a struct that is still all 0.
    unsafe { jpeg_destroy_decompress(&mut self.0) }
  }
}

/// The colors to decode a JPEG to, from the ones it stores.
fn output_colors(stored: J_COLOR_SPACE) -> Result<J_COLOR_SPACE, String> {
  match stored {
    JCS_GRAYSCALE => Ok(JCS_GRAYSCALE),
    JCS_YCbCr | JCS_RGB => Ok(JCS_RGB),
    _ => Err("The JPEG isn't in RGB or greyscale.".into()),
  }
}

/// How many pixels, from 1 to 7, to decode each block of 8 to, or `None` if it needs all 8.
fn smallest_block(
  (width, height): (u32, u32),
  orientation: Option<Orientation>,
  is_large_enough: impl Fn((u32, u32)) -> bool,
) -> Option<u32> {
  let (width, height) = if orientation.is_some_and(lies_on_its_side) {
    (height, width)
  } else {
    (width, height)
  };
  // Rounded up, as libjpeg does.
  let decoded = |edge: u32, block: u32| (edge * block).div_ceil(FULL_BLOCK);
  (1..FULL_BLOCK).find(|&block| is_large_enough((decoded(width, block), decoded(height, block))))
}

fn lies_on_its_side(orientation: Orientation) -> bool {
  matches!(
    orientation,
    Orientation::Rotate90
      | Orientation::Rotate270
      | Orientation::Rotate90FlipH
      | Orientation::Rotate270FlipH
  )
}

/// How to turn the photo upright, from its EXIF metadata.
///
/// # Safety
/// The header of `info` must have been read.
unsafe fn read_orientation(info: &jpeg_decompress_struct) -> Option<Orientation> {
  let mut next = info.marker_list;
  // SAFETY: the list ends with a null pointer, and each of its parts holds `data_length` bytes.
  while let Some(part) = unsafe { next.as_ref() } {
    let data = unsafe { std::slice::from_raw_parts(part.data, part.data_length as usize) };
    if c_int::from(part.marker) == EXIF_MARKER
      && let Some(exif) = data.strip_prefix(EXIF_START)
    {
      return Orientation::from_exif_chunk(exif);
    }
    next = part.next;
  }
  None
}

/// The photo's ICC profile, put together from its parts.
///
/// # Safety
/// The header of `info` must have been read.
unsafe fn read_color_profile(info: &mut jpeg_decompress_struct) -> Option<Vec<u8>> {
  let (mut data, mut length) = (ptr::null_mut(), 0);
  // SAFETY: libjpeg allocates the profile, sets the two variables, and leaves freeing it to us.
  unsafe {
    if jpeg_read_icc_profile(info, &mut data, &mut length) != TRUE {
      return None;
    }
    let profile = std::slice::from_raw_parts(data, length as usize).to_vec();
    libc::free(data.cast());
    Some(profile)
  }
}

/// Decodes the pixels at the size and in the colors `info` asks for.
///
/// # Safety
/// The header of `info` must have been read, and its pixels not yet.
unsafe fn read_pixels(info: &mut jpeg_decompress_struct) -> Result<DynamicImage, String> {
  // SAFETY: `row` has room for one row, as `output_width` and `output_components` are set by
  // `jpeg_start_decompress`. A file that ends early still gives all rows, the last ones in grey.
  unsafe {
    jpeg_start_decompress(info);
    let (width, height) = (info.output_width, info.output_height);
    let row_length = width as usize * info.output_components as usize;
    let mut pixels = vec![0; row_length * height as usize];
    for row in pixels.chunks_exact_mut(row_length) {
      jpeg_read_scanlines(info, &mut row.as_mut_ptr(), 1);
    }
    if info.out_color_space == JCS_GRAYSCALE {
      GrayImage::from_raw(width, height, pixels).map(DynamicImage::ImageLuma8)
    } else {
      RgbImage::from_raw(width, height, pixels).map(DynamicImage::ImageRgb8)
    }
    .ok_or_else(|| "libjpeg gave an image of an unexpected size.".into())
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::jpeg::encode_jpeg;

  const SIZE: (u32, u32) = (80, 48);

  fn encoded(color_profile: &[u8]) -> Vec<u8> {
    encode_jpeg(&RgbImage::new(SIZE.0, SIZE.1), 90, color_profile).unwrap()
  }

  /// Decodes `bytes` with at least `least_edge` pixels along the longer edge.
  fn decode(bytes: &[u8], least_edge: u32) -> Result<Option<JpegPhoto>, String> {
    decode_smaller_jpeg(bytes, u64::MAX, |(width, height)| {
      width.max(height) >= least_edge
    })
  }

  fn decoded_size(least_edge: u32) -> Option<(u32, u32)> {
    let photo = decode(&encoded(b"profile"), least_edge).unwrap()?;
    Some((photo.image.width(), photo.image.height()))
  }

  #[test]
  fn decodes_the_smallest_size_that_is_large_enough() {
    assert_eq!(decoded_size(1), Some((10, 6)));
    assert_eq!(decoded_size(10), Some((10, 6)));
    assert_eq!(decoded_size(11), Some((20, 12)));
    assert_eq!(decoded_size(70), Some((70, 42)));
    assert_eq!(decoded_size(71), None);
  }

  #[test]
  fn puts_a_color_profile_together_from_its_parts() {
    // Longer than the 64 KB that fit in one part.
    let profile: Vec<u8> = (0..150_000_u32).map(|index| (index % 251) as u8).collect();
    let photo = decode(&encoded(&profile), 1).unwrap().unwrap();
    assert_eq!(photo.color_profile, Some(profile));
  }

  #[test]
  fn gives_an_error_for_a_damaged_file_instead_of_ending_the_process() {
    let whole = encoded(b"profile");
    // Cut off before the pixels start, and not a JPEG at all.
    for damaged in [&whole[..100], &whole[..3], b"not a photo", b""] {
      let error = decode(damaged, 1).err().unwrap();
      assert!(error.starts_with("libjpeg gave up"), "{error}");
    }
  }

  #[test]
  fn decodes_what_is_left_of_a_file_that_ends_early() {
    let whole = encoded(b"profile");
    let photo = decode(&whole[..whole.len() - 10], 1).unwrap().unwrap();
    assert_eq!((photo.image.width(), photo.image.height()), (10, 6));
  }
}
