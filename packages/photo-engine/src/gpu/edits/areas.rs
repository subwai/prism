//! Finds a photo's areas on the graphics card, as `guided_filter.rs` does on the processor: a slope and
//! an offset for each cell of a small grid.

use super::Render;
use super::buffers::{load_settings, make_buffer};
use crate::gpu::program::Program;
use crate::guided_filter::CellGrid;
use bytemuck::{Pod, Zeroable};
use wgpu::{Buffer, CommandEncoder, Device};

/// A cell of the grid holds two numbers.
const BYTES_PER_CELL: u64 = size_of::<[f32; 2]>() as u64;
/// How many cells `average_windows.wgsl` averages in one run.
const CELLS_IN_RUN: u32 = 32;

/// The grid of one run of `average_windows.wgsl`, as it declares it.
#[repr(C, align(16))]
#[derive(Clone, Copy, Pod, Zeroable)]
struct WindowGrid {
  columns: u32,
  rows: u32,
  radius: u32,
  unused: u32,
}

/// Room to find areas in. A render uses it again for each of its masks, so more of them take no more
/// memory.
pub struct AreaBuffers {
  /// What lines are fitted to: the mean brightness of the window around each cell, and that of its
  /// squares.
  windows: Buffer,
  /// Cells with rows and columns swapped, halfway through averaging.
  turned: Buffer,
  /// The lines highlights and shadows go by.
  pub tone_lines: Buffer,
  /// The lines clarity goes by, which tell detail from edges differently. Only masks have it.
  pub clarity_lines: Buffer,
}

impl AreaBuffers {
  pub fn new(device: &Device, grid: &CellGrid) -> Self {
    let make_cells = || make_buffer(device, u64::from(cell_count(grid)) * BYTES_PER_CELL);
    Self {
      windows: make_cells(),
      turned: make_cells(),
      tone_lines: make_cells(),
      clarity_lines: make_cells(),
    }
  }
}

fn cell_count(grid: &CellGrid) -> u32 {
  (grid.columns * grid.rows) as u32
}

impl Render<'_> {
  /// Measures how bright the window around each cell is. `measure_cells` is the program that reads the
  /// photo from `sources`.
  pub fn measure_windows(
    &self,
    commands: &mut CommandEncoder,
    measure_cells: &Program,
    sources: &[(u32, &Buffer)],
  ) {
    let windows = &self.areas.windows;
    let others = [(0, &self.settings), (1, &self.tables), (3, windows)];
    measure_cells.run(
      self.device,
      commands,
      &[&others, sources].concat(),
      cell_count(&self.grid),
    );
    self.average_windows(commands, windows);
  }

  /// Fits `lines` that smooth the detail away to the windows measured last. `fit_lines` is the program
  /// that knows how large detail is.
  pub fn fit_lines(&self, commands: &mut CommandEncoder, fit_lines: &Program, lines: &Buffer) {
    fit_lines.run(
      self.device,
      commands,
      &[(0, &self.settings), (3, &self.areas.windows), (4, lines)],
      cell_count(&self.grid),
    );
    // Every window that covers a cell has a say in its line.
    self.average_windows(commands, lines);
  }

  /// Replaces each cell with the mean of the square window around it: first along the rows, then along
  /// what were the columns.
  fn average_windows(&self, commands: &mut CommandEncoder, cells: &Buffer) {
    let turned = &self.areas.turned;
    let (columns, rows) = (self.grid.columns as u32, self.grid.rows as u32);
    for (from, to, columns, rows) in [
      (cells, turned, columns, rows),
      (turned, cells, rows, columns),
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
}
