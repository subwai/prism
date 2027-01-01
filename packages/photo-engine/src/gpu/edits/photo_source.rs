//! The photo in the form it comes to the graphics card in, and the settings its programs read it with.

use super::buffers::{load_pixels, load_settings};
use super::settings::{ColorMatrix, pad_rows};
use super::tables::Tables;
use crate::bayer::BayerMosaic;
use crate::bayer::blown_out::NEARLY_FULL;
use crate::bayer::demosaic::{AlongFilter, GreenFilter, OppositeFilter};
use crate::gpu::program::SourceFile;
use crate::gpu::renderer::GpuRenderer;
use crate::photo_pixels::PhotoPixels;
use crate::screen_colors::ScreenColors;
use bytemuck::{Pod, Zeroable, cast_slice};
use wgpu::{Buffer, Device};

/// The numbers the programs tell the forms of a photo apart by.
const CONVERTED: u32 = 0;
const STORED: u32 = 1;
const BAYER: u32 = 2;
const BAYER_AT_HALF_SIZE: u32 = 3;

/// The files of a program that reads the photo with `photo_color`. They need `settings.wgsl`.
pub const PHOTO_SOURCE: SourceFile = SourceFile {
  text: concat!(
    include_str!("photo_source/photo_source.wgsl"),
    include_str!("photo_source/unpack_srgb_p3.wgsl"),
    include_str!("photo_source/demosaic_bayer.wgsl"),
  ),
  constants: &[
    ("CONVERTED", CONVERTED as f64),
    ("STORED", STORED as f64),
    ("BAYER", BAYER as f64),
    ("NEARLY_FULL", NEARLY_FULL as f64),
    ("GREEN_CENTER", GreenFilter::CENTER as f64),
    ("GREEN_NEAR", GreenFilter::NEAR as f64),
    ("GREEN_FAR", GreenFilter::FAR as f64),
    ("ALONG_CENTER", AlongFilter::CENTER as f64),
    ("ALONG_NEAR", AlongFilter::NEAR as f64),
    ("ALONG_CORNER", AlongFilter::CORNER as f64),
    ("ALONG_FAR_ALONG", AlongFilter::FAR_ALONG as f64),
    ("ALONG_FAR_ACROSS", AlongFilter::FAR_ACROSS as f64),
    ("OPPOSITE_CENTER", OppositeFilter::CENTER as f64),
    ("OPPOSITE_CORNER", OppositeFilter::CORNER as f64),
    ("OPPOSITE_FAR", OppositeFilter::FAR as f64),
  ],
};

/// How to read the photo, as `photo_source.wgsl` declares it. Both must have the same fields in the same
/// order.
#[repr(C, align(16))]
#[derive(Clone, Copy, Default, Pod, Zeroable)]
pub struct SourceSettings {
  /// From the light of a stored photo's channels, or from a sensor's.
  to_working_space: ColorMatrix,
  /// One of the numbers above. The fields after it are for some forms only.
  form: u32,
  /// For a stored photo: where the light of each stored value is among the tables, 256 for red, then green,
  /// then blue.
  first_screen_light: u32,
  /// The photo's width.
  width: u32,
  /// For a sensor, which has twice the photo's width and height at half size. The fields after these are
  /// those of `BayerMosaic`.
  sensor_width: u32,
  sensor_height: u32,
  unused: [u32; 3],
  filters: [u32; 4],
  black: [f32; 4],
  gains: [f32; 4],
  brightest: [f32; 4],
  /// The light of a full pixel of each color. The fourth number is unused.
  brightest_color: [f32; 4],
}

impl SourceSettings {
  /// For a photo in the working space.
  fn converted() -> Self {
    Self {
      form: CONVERTED,
      ..Self::default()
    }
  }

  fn stored(colors: &ScreenColors, tables: &mut Tables) -> Self {
    Self {
      to_working_space: pad_rows(&colors.to_working_space),
      form: STORED,
      first_screen_light: tables.add(colors.light.iter().flat_map(|light| light.iter().copied())),
      ..Self::default()
    }
  }

  fn bayer(mosaic: &BayerMosaic, half_size: bool) -> Self {
    let [red, green, blue] = mosaic.brightest_color();
    Self {
      to_working_space: pad_rows(&mosaic.to_working_space),
      form: if half_size { BAYER_AT_HALF_SIZE } else { BAYER },
      width: mosaic.developed_size(half_size).0,
      sensor_width: mosaic.width,
      sensor_height: mosaic.height,
      filters: mosaic.filters.map(|color| color as u32),
      black: mosaic.black,
      gains: mosaic.gains,
      brightest: mosaic.brightest,
      brightest_color: [red, green, blue, 0.0],
      ..Self::default()
    }
  }
}

/// A photo on the graphics card, for programs to read.
pub struct PhotoSource {
  pub pixels: Buffer,
  pub settings: Buffer,
}

impl PhotoSource {
  /// Loads `photo`, whose `settings` are those `PhotoPixels::source_settings` gave.
  pub fn load(
    renderer: &GpuRenderer,
    photo: &PhotoPixels,
    settings: &SourceSettings,
  ) -> Result<Self, String> {
    Ok(Self {
      pixels: load_pixels(&renderer.device, &renderer.queue, photo.as_bytes())?,
      settings: load_settings(&renderer.device, settings),
    })
  }

  /// A photo that a program wrote in the working space.
  pub fn converted(device: &Device, pixels: Buffer) -> Self {
    Self {
      pixels,
      settings: load_settings(device, &SourceSettings::converted()),
    }
  }
}

impl PhotoPixels {
  /// How the programs read this photo. Puts the tables they need in `tables`.
  pub fn source_settings(&self, tables: &mut Tables) -> SourceSettings {
    match self {
      Self::Converted(_) => SourceSettings::converted(),
      Self::Stored { colors, .. } => SourceSettings::stored(colors, tables),
      Self::Bayer { mosaic, half_size } => SourceSettings::bayer(mosaic, *half_size),
    }
  }

  /// The pixels as `photo_source.wgsl` reads them.
  pub fn as_bytes(&self) -> &[u8] {
    match self {
      Self::Converted(image) => cast_slice(image),
      Self::Stored { image, .. } => image,
      Self::Bayer { mosaic, .. } => cast_slice(&mosaic.values),
    }
  }
}
