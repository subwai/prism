//! Runs a photo's prepared edits on the graphics card.
//!
//! The photo goes there once and the finished image comes back once. In between, each step is a
//! program that reads one buffer and writes the next. The steps come in the same order as in
//! `run_on_cpu.rs`, and give the same colors.

mod buffers;
mod image_places;
mod lanczos_weights;
pub mod programs;
mod settings;
mod tables;

use super::program::Program;
use super::read_back::run_and_read_back;
use super::renderer::GpuRenderer;
use crate::guided_filter::CellGrid;
use crate::photo_pixels::PhotoPixels;
use crate::prepared_pipeline::PreparedPipeline;
use crate::tone::ToneChange;
use buffers::{load_numbers, load_pixels, load_settings, make_buffer, make_image};
use bytemuck::{Pod, Zeroable, cast_slice};
use image::RgbImage;
use image_places::{ImagePlace, ImagePlaces};
use programs::EditPrograms;
use settings::Settings;
use tables::Tables;
use wgpu::{Buffer, CommandEncoder, CommandEncoderDescriptor, Device};

/// A cell of the grid that areas are found on holds two numbers.
const BYTES_PER_CELL: u64 = size_of::<[f32; 2]>() as u64;
/// How many cells `average_windows.wgsl` averages in one run.
const CELLS_IN_RUN: u32 = 32;
/// How many pixels `finish_photo.wgsl` stores at once, and in how many bytes.
const PIXELS_AT_ONCE: u32 = 4;
const BYTES_AT_ONCE: u64 = 12;

/// Edits `photo`, crops and shrinks it, and gives it in Display P3.
pub fn edit_photo(
  renderer: &GpuRenderer,
  photo: &PhotoPixels,
  edits: &PreparedPipeline,
) -> Result<RgbImage, String> {
  let places = ImagePlaces::new(photo.dimensions(), edits);
  check_fits(renderer, &places)?;
  let programs = renderer.edit_programs()?;

  // Kept until the finished image is back, when all the buffers are dropped, too.
  let _turn = renderer.wait_for_turn();
  let device = &renderer.device;
  let render = Render::new(device, programs, photo, edits, places);
  let photo = load_pixels(device, &renderer.queue, photo.as_bytes())?;
  let mut commands = device.create_command_encoder(&CommandEncoderDescriptor::default());
  let areas = render.find_areas(&mut commands, &photo, edits);
  let stored = if render.places.is_turned || render.places.shrinks() {
    let adjusted = render.adjust_whole_photo(&mut commands, &photo, &areas);
    render.crop_and_finish(&mut commands, adjusted)
  } else {
    render.adjust_and_finish(&mut commands, &photo, &areas)
  };
  let bytes = run_and_read_back(renderer, commands, &stored)?;
  to_image(bytes, edits.finished_size)
}

/// Fails if an image on the way is too large for one of the card's buffers, as a wide panorama can be.
fn check_fits(renderer: &GpuRenderer, places: &ImagePlaces) -> Result<(), String> {
  // The finished image is never larger than the cropped one.
  for place in [&places.photo, &places.cropped] {
    if !renderer.can_fit_rgba32f(place.width, place.height) {
      return Err(format!(
        "a photo of {} × {} pixels is too large for its memory.",
        place.width, place.height
      ));
    }
  }
  Ok(())
}

/// The finished image, from the bytes `finish_photo.wgsl` stored. They can end with a few too many.
fn to_image(mut bytes: Vec<u8>, (width, height): (u32, u32)) -> Result<RgbImage, String> {
  bytes.truncate(width as usize * height as usize * 3);
  RgbImage::from_raw(width, height, bytes)
    .ok_or_else(|| "the graphics card gave an image of an unexpected size.".into())
}

/// One render: the programs to run, and what they all read.
struct Render<'a> {
  device: &'a Device,
  programs: &'a EditPrograms,
  places: ImagePlaces,
  /// The grid the photo's areas are found on.
  grid: CellGrid,
  settings: Buffer,
  tables: Buffer,
}

/// The grid of one run of `average_windows.wgsl`, as it declares it.
#[repr(C, align(16))]
#[derive(Clone, Copy, Pod, Zeroable)]
struct WindowGrid {
  columns: u32,
  rows: u32,
  radius: u32,
  unused: u32,
}

impl<'a> Render<'a> {
  fn new(
    device: &'a Device,
    programs: &'a EditPrograms,
    photo: &PhotoPixels,
    edits: &PreparedPipeline,
    places: ImagePlaces,
  ) -> Self {
    let grid = CellGrid::for_picture(places.photo.width as usize, places.photo.height as usize);
    let mut tables = Tables::default();
    let settings = Settings::new(photo, edits, &places, &grid, &mut tables);
    Self {
      device,
      programs,
      places,
      grid,
      settings: load_settings(device, &settings),
      tables: load_numbers(device, tables.values()),
    }
  }

  /// Finds the areas highlights and shadows go by: a slope and an offset for each cell of the grid.
  /// Without those sliders nothing reads them, so they are left empty.
  fn find_areas(
    &self,
    commands: &mut CommandEncoder,
    photo: &Buffer,
    edits: &PreparedPipeline,
  ) -> Buffer {
    let cell_count = (self.grid.columns * self.grid.rows) as u32;
    let cells = make_buffer(self.device, u64::from(cell_count) * BYTES_PER_CELL);
    if !edits.tone.as_ref().is_some_and(ToneChange::uses_areas) {
      return cells;
    }
    self.programs.measure_cells.run(
      self.device,
      commands,
      &[
        (0, &self.settings),
        (1, &self.tables),
        (2, photo),
        (3, &cells),
      ],
      cell_count,
    );
    self.average_windows(commands, &cells);
    self.programs.fit_lines.run(
      self.device,
      commands,
      &[(0, &self.settings), (3, &cells)],
      cell_count,
    );
    // Every window that covers a cell has a say in its line.
    self.average_windows(commands, &cells);
    cells
  }

  /// Replaces each cell with the mean of the square window around it: first along the rows, then along
  /// what were the columns.
  fn average_windows(&self, commands: &mut CommandEncoder, cells: &Buffer) {
    let turned = make_buffer(self.device, cells.size());
    let (columns, rows) = (self.grid.columns as u32, self.grid.rows as u32);
    for (from, to, columns, rows) in [
      (cells, &turned, columns, rows),
      (&turned, cells, rows, columns),
    ] {
      let grid = WindowGrid {
        columns,
        rows,
        radius: self.grid.radius as u32,
        unused: 0,
      };
      self.programs.average_windows.run(
        self.device,
        commands,
        &[(0, &load_settings(self.device, &grid)), (1, from), (2, to)],
        columns.div_ceil(CELLS_IN_RUN) * rows,
      );
    }
  }

  /// Applies white balance, tone, curves and colors to the photo.
  fn adjust_whole_photo(
    &self,
    commands: &mut CommandEncoder,
    photo: &Buffer,
    areas: &Buffer,
  ) -> Buffer {
    let adjusted = make_image(self.device, &self.places.photo);
    self.programs.adjust_whole_photo.run(
      self.device,
      commands,
      &[
        (0, &self.settings),
        (1, &self.tables),
        (2, photo),
        (3, areas),
        (4, &adjusted),
      ],
      self.places.photo.pixel_count(),
    );
    adjusted
  }

  /// Samples the crop's frame if it is turned. One that isn't stays where it is in the photo.
  fn straighten(&self, commands: &mut CommandEncoder, photo: Buffer) -> Buffer {
    if !self.places.is_turned {
      return photo;
    }
    let cropped = make_image(self.device, &self.places.cropped);
    self.programs.straighten.run(
      self.device,
      commands,
      &[(0, &self.settings), (2, &photo), (3, &cropped)],
      self.places.cropped.pixel_count(),
    );
    cropped
  }

  /// Straightens, crops and shrinks the adjusted photo, as far as its edits and size ask for, and
  /// finishes it.
  fn crop_and_finish(&self, commands: &mut CommandEncoder, adjusted: Buffer) -> Buffer {
    let cropped = self.straighten(commands, adjusted);
    if self.places.shrinks() {
      let narrower = self.shrink_across(commands, &cropped);
      self.finish(
        commands,
        &self.programs.shrink_and_finish,
        &[(2, &narrower)],
      )
    } else {
      self.finish(
        commands,
        &self.programs.finish_straightened,
        &[(2, &cropped)],
      )
    }
  }

  /// Shrinks the cropped image to its finished width. It keeps its height.
  fn shrink_across(&self, commands: &mut CommandEncoder, cropped: &Buffer) -> Buffer {
    let size = ImagePlace::whole((self.places.finished.width, self.places.cropped.height));
    let narrower = make_image(self.device, &size);
    self.programs.shrink_across.run(
      self.device,
      commands,
      &[
        (0, &self.settings),
        (1, &self.tables),
        (2, cropped),
        (3, &narrower),
      ],
      size.pixel_count(),
    );
    narrower
  }

  /// Does everything to the photo in one program. A 24-megapixel photo then never takes the 384 MB it
  /// does between two programs, and making room for those takes longer than any of the edits.
  fn adjust_and_finish(
    &self,
    commands: &mut CommandEncoder,
    photo: &Buffer,
    areas: &Buffer,
  ) -> Buffer {
    let program = &self.programs.adjust_and_finish;
    self.finish(commands, program, &[(2, photo), (3, areas)])
  }

  /// Runs the last program of a render, which stores the finished image it makes from `sources`.
  fn finish(
    &self,
    commands: &mut CommandEncoder,
    program: &Program,
    sources: &[(u32, &Buffer)],
  ) -> Buffer {
    let run_count = self.places.finished.pixel_count().div_ceil(PIXELS_AT_ONCE);
    let stored = make_buffer(self.device, u64::from(run_count) * BYTES_AT_ONCE);
    let others = [(0, &self.settings), (1, &self.tables), (5, &stored)];
    let buffers = [&others, sources].concat();
    program.run(self.device, commands, &buffers, run_count);
    stored
  }
}

impl PhotoPixels {
  /// The pixels as `unpack_srgb_p3.wgsl` reads them.
  fn as_bytes(&self) -> &[u8] {
    match self {
      Self::Converted(image) => cast_slice(image),
      Self::Stored { image, .. } => image,
    }
  }
}
