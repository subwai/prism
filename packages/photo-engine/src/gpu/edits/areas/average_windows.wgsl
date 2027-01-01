// Averages each cell of a grid with its neighbors in the same row, and writes the means with rows and
// columns swapped. Run twice, it gives the means of square windows. `guided_filter.rs` does the same.

struct Grid {
  columns: u32,
  rows: u32,
  // How many cells a window reaches to each side of its middle.
  radius: u32,
  unused: u32,
}

// How many cells in a row to average one after the other. The window slides from one to the next, which
// takes two reads, and reading a whole window takes 33.
const CELLS_IN_RUN = 32u;

@group(0) @binding(0) var<uniform> grid: Grid;
@group(0) @binding(1) var<storage, read> cells: array<vec2f>;
@group(0) @binding(2) var<storage, read_write> turned_means: array<vec2f>;

@compute @workgroup_size(GROUP_SIZE)
fn average_windows(
  @builtin(global_invocation_id) id: vec3u,
  @builtin(num_workgroups) groups: vec3u,
) {
  let run = item_number(id, groups);
  let runs_in_row = (grid.columns + CELLS_IN_RUN - 1u) / CELLS_IN_RUN;
  let row = run / runs_in_row;
  if row >= grid.rows {
    return;
  }
  let first_cell = row * grid.columns;
  let first_column = run % runs_in_row * CELLS_IN_RUN;

  var start = first_column - min(first_column, grid.radius);
  var end = min(first_column + grid.radius, grid.columns);
  var sum = vec2f(0.0);
  for (var column = start; column < end; column++) {
    sum += cells[first_cell + column];
  }
  let end_column = min(first_column + CELLS_IN_RUN, grid.columns);
  for (var column = first_column; column < end_column; column++) {
    if column + grid.radius < grid.columns {
      sum += cells[first_cell + end];
      end++;
    }
    if start + grid.radius < column {
      sum -= cells[first_cell + start];
      start++;
    }
    turned_means[column * grid.rows + row] = sum / f32(end - start);
  }
}
