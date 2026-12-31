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

/// The most cells the grid has along the photo's longer edge.
const MAX_GRID_EDGE: usize = 1024;
/// How far a window reaches to each side of its middle, as one part in this many of the longer edge.
const WINDOW_REACH: usize = 64;

/// The lines fitted to a picture, from which it can be smoothed row by row.
pub struct GuidedFilter {
  /// Pixels along each side of a grid cell.
  cell_edge: usize,
  /// Cells in each row of the grid.
  columns: usize,
  /// Each cell's slope, row after row.
  slopes: Vec<f32>,
  /// Each cell's offset, row after row.
  offsets: Vec<f32>,
}

impl GuidedFilter {
  /// Fits the lines to a picture of `width` by `height` values.
  ///
  /// `fill_row` writes the values of one row. Differences well below `detail_size` are smoothed away,
  /// and ones well above it are kept as edges.
  pub fn fit(
    width: usize,
    height: usize,
    detail_size: f32,
    fill_row: impl FnMut(usize, &mut [f32]),
  ) -> Self {
    let longer_edge = width.max(height);
    let cell_edge = longer_edge.div_ceil(MAX_GRID_EDGE);
    let columns = width.div_ceil(cell_edge);
    let radius = (longer_edge.div_ceil(cell_edge) / WINDOW_REACH).max(1);

    let values = average_cells(width, height, cell_edge, fill_row);
    let squares: Vec<f32> = values.iter().map(|value| value * value).collect();
    let means = window_means(&values, columns, radius);
    let mean_squares = window_means(&squares, columns, radius);

    let (slopes, offsets): (Vec<f32>, Vec<f32>) = means
      .iter()
      .zip(&mean_squares)
      .map(|(mean, mean_square)| {
        let variance = (mean_square - mean * mean).max(0.0);
        let slope = variance / (variance + detail_size * detail_size);
        (slope, mean * (1.0 - slope))
      })
      .unzip();
    Self {
      cell_edge,
      columns,
      // Every window that covers a cell has a say in its line.
      slopes: window_means(&slopes, columns, radius),
      offsets: window_means(&offsets, columns, radius),
    }
  }

  /// Smooths the values of row `y` in place.
  pub fn smooth_row(&self, y: usize, values: &mut [f32]) {
    let rows = self.slopes.len() / self.columns;
    let (top, down) = self.cell_before(y, rows);
    let bottom = (top + 1).min(rows - 1);
    for (x, value) in values.iter_mut().enumerate() {
      let (left, across) = self.cell_before(x, self.columns);
      let right = (left + 1).min(self.columns - 1);
      // Blends the four nearest cells, or the grid's cells would show in the picture.
      let blend = |cells: &[f32]| {
        let upper = mix(
          cells[top * self.columns + left],
          cells[top * self.columns + right],
          across,
        );
        let lower = mix(
          cells[bottom * self.columns + left],
          cells[bottom * self.columns + right],
          across,
        );
        mix(upper, lower, down)
      };
      *value = blend(&self.slopes) * *value + blend(&self.offsets);
    }
  }

  /// The last of `count` cells whose middle is before a pixel, and how far the pixel is from there
  /// to the next cell's middle, from 0 to 1.
  fn cell_before(&self, pixel: usize, count: usize) -> (usize, f32) {
    let place = (pixel as f32 + 0.5) / self.cell_edge as f32 - 0.5;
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
  mut fill_row: impl FnMut(usize, &mut [f32]),
) -> Vec<f32> {
  let columns = width.div_ceil(cell_edge);
  let mut row = vec![0.0; width];
  let mut cells = Vec::with_capacity(columns * height.div_ceil(cell_edge));
  for top in (0..height).step_by(cell_edge) {
    let bottom = (top + cell_edge).min(height);
    let mut sums = vec![0.0_f32; columns];
    for y in top..bottom {
      fill_row(y, &mut row);
      for (sum, values) in sums.iter_mut().zip(row.chunks(cell_edge)) {
        *sum += values.iter().sum::<f32>();
      }
    }
    cells.extend(sums.iter().enumerate().map(|(column, sum)| {
      let cell_width = cell_edge.min(width - column * cell_edge);
      sum / (cell_width * (bottom - top)) as f32
    }));
  }
  cells
}

/// The mean of the square window around each cell, `radius` cells to every side. It takes the same
/// time whatever the radius is.
fn window_means(cells: &[f32], columns: usize, radius: usize) -> Vec<f32> {
  let rows = cells.len() / columns;
  // Rows first, then what were the columns, which also turns the grid back.
  let turned = row_means_turned(cells, columns, radius);
  row_means_turned(&turned, rows, radius)
}

/// The mean of each cell and its neighbors in the same row, with rows and columns swapped.
fn row_means_turned(cells: &[f32], columns: usize, radius: usize) -> Vec<f32> {
  let rows = cells.len() / columns;
  let mut means = vec![0.0; cells.len()];
  for (y, row) in cells.chunks_exact(columns).enumerate() {
    // The window slides along the row: one cell comes in on the right as one drops out on the left.
    let mut sum: f64 = row.iter().take(radius).copied().map(f64::from).sum();
    for x in 0..columns {
      if let Some(entering) = row.get(x + radius) {
        sum += f64::from(*entering);
      }
      if x > radius {
        sum -= f64::from(row[x - radius - 1]);
      }
      let cells_in_window = (x + radius + 1).min(columns) - x.saturating_sub(radius);
      means[x * rows + y] = (sum / cells_in_window as f64) as f32;
    }
  }
  means
}
