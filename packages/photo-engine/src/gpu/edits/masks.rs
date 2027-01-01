//! Applies a photo's masks on the graphics card, as the processor's `masks.rs` does.
//!
//! Each group changes the photo in place, so a photo with many takes no more of the card's memory for
//! its pixels than one with a single group.

mod brush_tiles;
pub mod programs;
mod settings;

use super::Render;
use super::buffers::{load_numbers, load_settings, make_buffer, make_settings};
use super::image_places::ImagePlace;
use super::tables::Tables;
use crate::gpu::renderer::GpuRenderer;
use crate::masks::{MaskChange, needs_color_extent};
use programs::MaskPrograms;
use settings::MaskSettings;
use wgpu::{Buffer, CommandEncoder, Device};

/// The least and the most of each part of a color, as `cie_lab.wgsl` declares them.
type ColorExtent = [[f32; 4]; 2];

/// The masks of one render: the programs to run, and what they read.
pub struct Masks<'a> {
  programs: &'a MaskPrograms,
  changes: &'a [MaskChange<'a>],
  settings: MaskSettings,
}

/// The lists that all groups share, on the card.
struct SharedLists {
  shapes: Buffer,
  dabs: Buffer,
  tiles: Buffer,
  dab_numbers: Buffer,
}

impl<'a> Masks<'a> {
  /// Prepares `changes` for `photo`, and puts the curves and colors they need in `tables`. `None` without
  /// any. Fails if their brushes need too much memory.
  pub fn new(
    renderer: &'a GpuRenderer,
    changes: &'a [MaskChange],
    photo: &ImagePlace,
    tables: &mut Tables,
  ) -> Result<Option<Self>, String> {
    if changes.is_empty() {
      return Ok(None);
    }
    Ok(Some(Self {
      programs: renderer.mask_programs()?,
      changes,
      settings: MaskSettings::new(changes, photo, tables)?,
    }))
  }

  /// Applies the groups to `adjusted`, one after the other.
  pub(super) fn apply(&self, render: &Render, commands: &mut CommandEncoder, adjusted: &Buffer) {
    let lists = SharedLists::load(render.device, &self.settings);
    let color_extent = self.measure_colors(render, commands, adjusted);
    for (change, group) in self.changes.iter().zip(&self.settings.groups) {
      self.find_areas(render, commands, change, adjusted);
      self.programs.apply_mask_group.run(
        render.device,
        commands,
        &[
          (0, &render.settings),
          (1, &render.tables),
          (2, adjusted),
          (3, &render.areas.clarity_lines),
          (4, &render.areas.tone_lines),
          (5, &load_settings(render.device, group)),
          (6, &lists.shapes),
          (7, &lists.dabs),
          (8, &lists.tiles),
          (9, &lists.dab_numbers),
          (10, &color_extent),
        ],
        render.places.photo.pixel_count(),
      );
    }
  }

  /// Measures the extent of the colors of `adjusted`, before the first group changes them. Left empty if
  /// no shape is a color range.
  fn measure_colors(
    &self,
    render: &Render,
    commands: &mut CommandEncoder,
    adjusted: &Buffer,
  ) -> Buffer {
    let extent = make_settings::<ColorExtent>(render.device);
    if !needs_color_extent(self.changes) {
      return extent;
    }
    // Room for every row, though only every few are measured in a large photo.
    let row_count = render.places.photo.height;
    let rows = make_buffer(
      render.device,
      u64::from(row_count) * size_of::<ColorExtent>() as u64,
    );
    self.programs.measure_colors_of_rows.run(
      render.device,
      commands,
      &[(0, &render.settings), (2, adjusted), (3, &rows)],
      row_count,
    );
    self.programs.join_rows.run(
      render.device,
      commands,
      &[(0, &render.settings), (3, &rows), (4, &extent)],
      1,
    );
    extent
  }

  /// Finds the areas of `adjusted` that clarity goes by, and those that highlights and shadows do, as far
  /// as `change` uses them.
  fn find_areas(
    &self,
    render: &Render,
    commands: &mut CommandEncoder,
    change: &MaskChange,
    adjusted: &Buffer,
  ) {
    let Some(scene_light) = &change.change.scene_light else {
      return;
    };
    let uses_clarity = scene_light.clarity.is_some();
    let uses_tone_areas = scene_light.tone.uses_areas();
    if uses_clarity || uses_tone_areas {
      // Measured once for both.
      render.measure_windows(commands, &self.programs.measure_cells, &[(2, adjusted)]);
    }
    if uses_clarity {
      let lines = &render.areas.clarity_lines;
      render.fit_lines(commands, &self.programs.fit_clarity_lines, lines);
    }
    if uses_tone_areas {
      let lines = &render.areas.tone_lines;
      render.fit_lines(commands, &render.programs.fit_tone_lines, lines);
    }
  }
}

impl SharedLists {
  fn load(
    device: &Device,
    MaskSettings {
      shapes, brushes, ..
    }: &MaskSettings,
  ) -> Self {
    Self {
      shapes: load_numbers(device, shapes),
      dabs: load_numbers(device, &brushes.dabs),
      tiles: load_numbers(device, &brushes.tiles),
      dab_numbers: load_numbers(device, &brushes.dab_numbers),
    }
  }
}
