//! A guided filter: smooths a picture's small detail away but keeps its edges sharp.
//!
//! In each small window it fits a straight line, `smooth = slope × value + offset`. Where the window
//! holds only fine detail, the slope is near 0 and the result is the window's mean. Where it holds an
//! edge, the slope is near 1 and the result follows the values themselves, so nothing bleeds across
//! the edge. An ordinary blur would, which shows as a pale or dark halo once a tone step uses it.
//!
//! The lines are fitted on a small grid of averages, and each pixel then uses its own value with the
//! line for its place. So the memory needed has a fixed limit however large the photo is, and a
//! thumbnail and the full photo come out alike. After He and Sun, "Fast Guided Filter" (2015).

use crate::parallel_rows::for_each_row;

/// The most cells the grid has along the photo's longer edge.
const MAX_GRID_EDGE: usize = 1024;
/// How far a window reaches to each side of its middle, as one part in this many of the longer edge.
const WINDOW_REACH: usize = 64;

/// The grid a picture is averaged on.
#[derive(Clone, Copy)]
pub struct CellGrid {
  /// Pixels along each side of a cell.
  pub cell_edge: usize,
  /// Cells in each row.
  pub columns: usize,
  /// Cells in each column.
  pub rows: usize,
  /// How many cells a window reaches to each side of its middle.
  pub radius: usize,
}

impl CellGrid {
  /// For a picture of `width` by `height` values.
  pub fn for_picture(width: usize, height: usize) -> Self {
    let longer_edge = width.max(height);
    let cell_edge = longer_edge.div_ceil(MAX_GRID_EDGE);
    Self {
      cell_edge,
      columns: width.div_ceil(cell_edge),
      rows: height.div_ceil(cell_edge),
      radius: (longer_edge.div_ceil(cell_edge) / WINDOW_REACH).max(1),
    }
  }
}

/// What lines are fitted to: the means of a picture around each cell of the grid. Filters that keep
/// edges of different sizes can share them, as measuring takes longer than fitting.
pub struct WindowMeans {
  grid: CellGrid,
  /// The mean of the values in the window around each cell, row after row.
  values: Vec<f32>,
  /// The mean of their squares.
  squares: Vec<f32>,
}

impl WindowMeans {
  /// Measures a picture of `width` by `height` values. `fill_row` writes the values of one row.
  pub fn measure(
    width: usize,
    height: usize,
    fill_row: impl Fn(usize, &mut [f32]) + Send + Sync,
  ) -> Self {
    let grid = CellGrid::for_picture(width, height);
    let values = average_cells(width, height, grid.cell_edge, fill_row);
    let squares: Vec<f32> = values.iter().map(|value| value * value).collect();
    Self {
      grid,
      values: window_means(&values, grid.columns, grid.radius),
      squares: window_means(&squares, grid.columns, grid.radius),
    }
  }
}

/// The lines fitted to a picture, from which it can be smoothed row by row.
pub struct GuidedFilter {
  grid: CellGrid,
  /// Each cell's slope, row after row.
  slopes: Vec<f32>,
  /// Each cell's offset, row after row.
  offsets: Vec<f32>,
}

impl GuidedFilter {
  /// Fits the lines to a picture. Differences well below `detail_size` are smoothed away, and ones
  /// well above it are kept as edges.
  pub fn fit(means: &WindowMeans, detail_size: f32) -> Self {
    let WindowMeans {
      grid,
      values,
      squares,
    } = means;
    let (slopes, offsets): (Vec<f32>, Vec<f32>) = values
      .iter()
      .zip(squares)
      .map(|(mean, mean_square)| {
        let variance = (mean_square - mean * mean).max(0.0);
        let slope = variance / (variance + detail_size * detail_size);
        (slope, mean * (1.0 - slope))
      })
      .unzip();
    Self {
      grid: *grid,
      // Every window that covers a cell has a say in its line.
      slopes: window_means(&slopes, grid.columns, grid.radius),
      offsets: window_means(&offsets, grid.columns, grid.radius),
    }
  }

  /// Smooths part of a row in place. `x` and `y` are the place of its first value.
  pub fn smooth_row(&self, (x, y): (usize, usize), values: &mut [f32]) {
    let CellGrid { columns, rows, .. } = self.grid;
    let (top, down) = self.cell_before(y, rows);
    let bottom = (top + 1).min(rows - 1);
    // Blends the four nearest cells, or the grid's cells would show in the picture. Those above and
    // below are blended first, once for all the pixels between them.
    let mut lines = [(0.0, 0.0); MAX_GRID_EDGE];
    let lines = &mut lines[..columns];
    for (column, line) in lines.iter_mut().enumerate() {
      let blend = |cells: &[f32]| {
        mix(
          cells[top * columns + column],
          cells[bottom * columns + column],
          down,
        )
      };
      *line = (blend(&self.slopes), blend(&self.offsets));
    }
    for (x, value) in (x..).zip(values) {
      let (left, across) = self.cell_before(x, columns);
      let (left_line, right_line) = (lines[left], lines[(left + 1).min(columns - 1)]);
      let slope = mix(left_line.0, right_line.0, across);
      let offset = mix(left_line.1, right_line.1, across);
      *value = slope * *value + offset;
    }
  }

  /// The last of `count` cells whose middle is before a pixel, and how far the pixel is from there
  /// to the next cell's middle, from 0 to 1.
  fn cell_before(&self, pixel: usize, count: usize) -> (usize, f32) {
    let place = (pixel as f32 + 0.5) / self.grid.cell_edge as f32 - 0.5;
    let place = place.clamp(0.0, (count - 1) as f32);
    (place as usize, place.fract())
  }
}

fn mix(from: f32, to: f32, amount: f32) -> f32 {
  from + (to - from) * amount
}

/// The mean of the values in each grid cell. Cells at the right and bottom edge may be cut off.
fn average_cells(
  width: usize,
  height: usize,
  cell_edge: usize,
  fill_row: impl Fn(usize, &mut [f32]) + Send + Sync,
) -> Vec<f32> {
  let columns = width.div_ceil(cell_edge);
  let mut cells = vec![0.0_f32; columns * height.div_ceil(cell_edge)];
  let make_room = || vec![0.0; width];
  for_each_row(&mut cells, columns, make_room, |row, cell_y, cells| {
    let top = cell_y * cell_edge;
    let bottom = (top + cell_edge).min(height);
    for y in top..bottom {
      fill_row(y, row);
      for (sum, values) in cells.iter_mut().zip(row.chunks(cell_edge)) {
        *sum += values.iter().sum::<f32>();
      }
    }
    for (column, cell) in cells.iter_mut().enumerate() {
      let cell_width = cell_edge.min(width - column * cell_edge);
      *cell /= (cell_width * (bottom - top)) as f32;
    }
  });
  cells
}

/// The mean of the square window around each cell, `radius` cells to every side. It takes the same
/// time whatever the radius is.
fn window_means(cells: &[f32], columns: usize, radius: usize) -> Vec<f32> {
  let rows = cells.len() / columns;
  // Along the rows first, then along what were the columns.
  let turned = turn(&row_means(cells, columns, radius), columns);
  turn(&row_means(&turned, rows, radius), rows)
}

/// The mean of each cell and its neighbors in the same row.
fn row_means(cells: &[f32], columns: usize, radius: usize) -> Vec<f32> {
  let mut means = vec![0.0; cells.len()];
  for_each_row(
    &mut means,
    columns,
    || (),
    |(), y, means| {
      let row = &cells[y * columns..][..columns];
      // The window slides along the row: one cell comes in on the right as one drops out on the left.
      let mut sum: f64 = row.iter().take(radius).copied().map(f64::from).sum();
      for (x, mean) in means.iter_mut().enumerate() {
        if let Some(entering) = row.get(x + radius) {
          sum += f64::from(*entering);
        }
        if x > radius {
          sum -= f64::from(row[x - radius - 1]);
        }
        let cells_in_window = (x + radius + 1).min(columns) - x.saturating_sub(radius);
        *mean = (sum / cells_in_window as f64) as f32;
      }
    },
  );
  means
}

/// The same cells with rows and columns swapped.
fn turn(cells: &[f32], columns: usize) -> Vec<f32> {
  let rows = cells.len() / columns;
  let mut turned = vec![0.0; cells.len()];
  for_each_row(
    &mut turned,
    rows,
    || (),
    |(), x, turned| {
      let column = cells[x..].iter().step_by(columns);
      for (turned, cell) in turned.iter_mut().zip(column) {
        *turned = *cell;
      }
    },
  );
  turned
}

#[cfg(test)]
mod tests {
  use super::*;

  /// A picture of fine waves with an edge down its middle, large enough for several threads.
  const SIZE: (usize, usize) = (3000, 1200);

  fn fill_row(_y: usize, values: &mut [f32]) {
    for (x, value) in values.iter_mut().enumerate() {
      let edge = if x < SIZE.0 / 2 { 0.0 } else { 4.0 };
      *value = edge + 0.1 * (x as f32 / 5.0).sin();
    }
  }

  #[test]
  fn smooths_detail_away_and_keeps_edges() {
    let filter = GuidedFilter::fit(&WindowMeans::measure(SIZE.0, SIZE.1, fill_row), 0.5);
    for y in [0, 700, SIZE.1 - 1] {
      let mut row = vec![0.0; SIZE.0];
      fill_row(y, &mut row);
      filter.smooth_row((0, y), &mut row);
      for (x, value) in row.iter().enumerate() {
        let from_edge = x.abs_diff(SIZE.0 / 2);
        let edge = if x < SIZE.0 / 2 { 0.0 } else { 4.0 };
        // Right beside the edge, the two sides share grid cells.
        if from_edge > 100 {
          assert!((value - edge).abs() < 0.03, "{value} at {x}, {y}");
        }
      }
    }
  }

  #[test]
  fn smooths_part_of_a_row_as_it_does_the_whole() {
    let filter = GuidedFilter::fit(&WindowMeans::measure(SIZE.0, SIZE.1, fill_row), 0.5);
    let mut whole = vec![0.0; SIZE.0];
    fill_row(400, &mut whole);
    let mut part = whole[1001..1999].to_vec();
    filter.smooth_row((0, 400), &mut whole);
    filter.smooth_row((1001, 400), &mut part);
    assert_eq!(part, whole[1001..1999]);
  }
}
