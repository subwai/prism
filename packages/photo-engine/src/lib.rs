//! Turns photos into images Prism can show: pulls the camera's own preview out of a RAW file, and
//! renders RAW, JPEG, TIFF and PNG photos upright, adjusted, straightened, cropped and resized, in
//! Display P3.
//!
//! Every call takes the photo's bytes, so nothing here reads the disk or a share, and runs on
//! libuv's thread pool, so decoding never blocks JavaScript.

use image::Rgb32FImage;
use napi::bindgen_prelude::{AsyncTask, Buffer};
use napi::{Env, Error, Result, Task};
use napi_derive::napi;
use std::panic::{AssertUnwindSafe, catch_unwind};

mod adjustments;
mod bayer;
mod brightness_stops;
mod color;
mod crop;
mod curve_table;
mod curves;
mod display_p3;
mod encode;
mod fast_math;
mod gpu;
mod guided_filter;
mod image_rows;
mod jpeg;
mod masks;
mod monotone_spline;
mod parallel_rows;
mod photo_pixels;
mod prepared_pipeline;
mod raw_photo;
mod render_acceleration;
mod render_photo;
mod resize;
mod run_edits;
mod run_on_cpu;
mod scene_light;
mod screen_colors;
mod sensor_colors;
mod slider;
mod smooth_step;
mod srgb_curve;
mod standard_photo;
mod tone;
mod vignette;
mod white_balance;
mod working_size;
mod working_space;

use adjustments::{
  ColorAdjustment, Crop, CurvesAdjustment, MaskGroup, ToneAdjustment, VignetteAdjustment,
  WhiteBalanceAdjustment,
};
use raw_photo::RawPhoto;
use render_photo::render;

/// An image in the colors `working_space` describes. A channel is 0 for black and 1 for
/// white, and can go over 1 between two steps, so no step loses detail the next one needs.
type LinearImage = Rgb32FImage;

/// How to render a photo, as `index.d.ts` describes.
#[napi(object)]
pub struct RenderPhotoOptions {
  pub half_size: Option<bool>,
  pub white_balance: Option<WhiteBalanceAdjustment>,
  pub tone: Option<ToneAdjustment>,
  pub curves: Option<CurvesAdjustment>,
  pub color: Option<ColorAdjustment>,
  pub masks: Option<Vec<MaskGroup>>,
  pub crop: Option<Crop>,
  pub vignette: Option<VignetteAdjustment>,
  pub max_edge: Option<f64>,
  #[napi(js_name = "type")]
  pub media_type: String,
  pub quality: Option<f64>,
  pub acceleration: Option<String>,
}

/// A rendered photo, encoded.
#[napi(object)]
pub struct RenderedPhoto {
  pub data: Buffer,
  pub width: u32,
  pub height: u32,
  #[napi(js_name = "type")]
  pub media_type: String,
}

/// The graphics card renders can use, as `index.d.ts` describes.
#[napi(object)]
#[derive(Default)]
pub struct GpuStatus {
  pub available: bool,
  pub reason: Option<String>,
  pub backend: Option<String>,
  pub adapter_name: Option<String>,
  pub max_buffer_size: Option<f64>,
  pub max_storage_buffer_binding_size: Option<f64>,
}

/// Runs `work` on libuv's thread pool, turning a failure into an error JavaScript sees. A decoder
/// that panics over a damaged photo fails only that photo, rather than ending the process.
fn attempt<T>(work: impl FnOnce() -> std::result::Result<T, String>) -> Result<T> {
  catch_unwind(AssertUnwindSafe(work))
    .unwrap_or_else(|_| Err("The photo's decoder failed.".into()))
    .map_err(Error::from_reason)
}

pub struct ExtractingRawPreview {
  raw_bytes: Buffer,
}

impl Task for ExtractingRawPreview {
  type Output = Option<Vec<u8>>;
  type JsValue = Option<Buffer>;

  fn compute(&mut self) -> Result<Self::Output> {
    attempt(|| {
      RawPhoto::open(&self.raw_bytes)?
        .ok_or("This is not a RAW photo Prism can read.")?
        .preview()
    })
  }

  fn resolve(&mut self, _env: Env, preview: Self::Output) -> Result<Self::JsValue> {
    Ok(preview.map(Buffer::from))
  }
}

/// Extracts the largest JPEG preview embedded in a RAW photo.
#[napi]
pub fn extract_raw_preview(raw_bytes: Buffer) -> AsyncTask<ExtractingRawPreview> {
  AsyncTask::new(ExtractingRawPreview { raw_bytes })
}

pub struct RenderingPhoto {
  input_bytes: Buffer,
  options: RenderPhotoOptions,
}

impl Task for RenderingPhoto {
  type Output = RenderedPhoto;
  type JsValue = RenderedPhoto;

  fn compute(&mut self) -> Result<Self::Output> {
    attempt(|| render(&self.input_bytes, &self.options))
  }

  fn resolve(&mut self, _env: Env, rendered: Self::Output) -> Result<Self::JsValue> {
    Ok(rendered)
  }
}

/// Renders a RAW, JPEG, TIFF or PNG photo as `options` says.
#[napi]
pub fn render_photo(input_bytes: Buffer, options: RenderPhotoOptions) -> AsyncTask<RenderingPhoto> {
  AsyncTask::new(RenderingPhoto {
    input_bytes,
    options,
  })
}

pub struct ReadingGpuStatus;

impl Task for ReadingGpuStatus {
  type Output = GpuStatus;
  type JsValue = GpuStatus;

  fn compute(&mut self) -> Result<Self::Output> {
    attempt(|| Ok(gpu::read_gpu_status()))
  }

  fn resolve(&mut self, _env: Env, status: Self::Output) -> Result<Self::JsValue> {
    Ok(status)
  }
}

/// Says whether renders can use the graphics card. On another thread, as starting the card takes time.
#[napi]
pub fn gpu_status() -> AsyncTask<ReadingGpuStatus> {
  AsyncTask::new(ReadingGpuStatus)
}
