//! Shrinks images on the graphics card, as `resize.rs` does on the processor: first across, then down. It
//! happens to the photo before its edits, where the finished image is small, and to what its crop leaves.

pub mod lanczos_weights;

use super::Render;
use super::buffers::{load_settings, make_buffer, make_image};
use super::image_places::ImagePlace;
use super::photo_source::PhotoSource;
use super::tables::{Tables, WeightsPlace};
use bytemuck::{Pod, Zeroable};
use lanczos_weights::LanczosWeights;
use wgpu::{Buffer, CommandEncoder};

/// A pixel in the working space, without the unused number that images between two programs have.
const BYTES_PER_PHOTO_PIXEL: u64 = size_of::<[f32; 3]>() as u64;

/// What to shrink, as `shrinking/settings.wgsl` declares it. Both must have the same fields in the same
/// order.
#[repr(C, align(16))]
#[derive(Clone, Copy, Pod, Zeroable)]
pub struct Shrinking {
  image: ImagePlace,
  /// The size it shrinks to.
  to: ImagePlace,
  /// The weights for each column, and for each row.
  columns: WeightsPlace,
  rows: WeightsPlace,
}

impl Shrinking {
  /// Puts the weights in `tables`. `None` if `image` has the size of `to` already.
  pub fn new(image: &ImagePlace, to: &ImagePlace, tables: &mut Tables) -> Option<Self> {
    (!image.has_size_of(to)).then(|| Self {
      image: *image,
      to: *to,
      columns: tables.add_weights(&LanczosWeights::new(image.width, to.width)),
      rows: tables.add_weights(&LanczosWeights::new(image.height, to.height)),
    })
  }
}

impl Render<'_> {
  /// Shrinks the photo before its edits.
  pub fn shrink_photo(
    &self,
    commands: &mut CommandEncoder,
    photo: &PhotoSource,
    shrinking: &Shrinking,
  ) -> PhotoSource {
    // Shrinking reads each pixel several times, and working out a RAW photo's color takes many steps.
    let converted = make_image(self.device, &shrinking.image);
    self.programs.convert_photo.run(
      self.device,
      commands,
      &[
        (1, &self.tables),
        (2, &photo.pixels),
        (3, &converted),
        (6, &photo.settings),
      ],
      shrinking.image.pixel_count(),
    );
    let settings = load_settings(self.device, shrinking);
    let narrower = self.shrink_across(commands, &converted, shrinking, &settings);
    let pixel_count = shrinking.to.pixel_count();
    let shrunk = make_buffer(self.device, u64::from(pixel_count) * BYTES_PER_PHOTO_PIXEL);
    self.programs.store_shrunk_photo.run(
      self.device,
      commands,
      &[
        (1, &self.tables),
        (2, &narrower),
        (3, &shrunk),
        (7, &settings),
      ],
      pixel_count,
    );
    PhotoSource::converted(self.device, shrunk)
  }

  /// Shrinks the edited and cropped photo to its finished size, and finishes it.
  pub fn shrink_and_finish(
    &self,
    commands: &mut CommandEncoder,
    cropped: &Buffer,
    shrinking: &Shrinking,
  ) -> Buffer {
    let settings = load_settings(self.device, shrinking);
    let narrower = self.shrink_across(commands, cropped, shrinking, &settings);
    self.finish(
      commands,
      &self.programs.shrink_and_finish,
      &[(2, &narrower), (7, &settings)],
    )
  }

  /// Shrinks `image` to its new width. It keeps its height.
  fn shrink_across(
    &self,
    commands: &mut CommandEncoder,
    image: &Buffer,
    shrinking: &Shrinking,
    settings: &Buffer,
  ) -> Buffer {
    let size = ImagePlace::whole((shrinking.to.width, shrinking.image.height));
    let narrower = make_image(self.device, &size);
    self.programs.shrink_across.run(
      self.device,
      commands,
      &[(1, &self.tables), (2, image), (3, &narrower), (7, settings)],
      size.pixel_count(),
    );
    narrower
  }
}
