// Finds a pixel's place on the grid that a photo's areas are found on, and blends the lines of the
// cells there, as `guided_filter.rs` does.

// The four cells around a pixel, and how far it is from the middle of the first to those of the others.
struct NearestCells {
  top_left: u32,
  bottom_left: u32,
  top_right: u32,
  bottom_right: u32,
  across: f32,
  down: f32,
}

// The last cell whose middle is before a pixel, and how far the pixel is to the next one's middle.
fn cell_before(pixel: u32, cells: u32) -> vec2f {
  let place = (f32(pixel) + 0.5) / f32(settings.areas.cell_edge) - 0.5;
  let inside = clamp(place, 0.0, f32(cells - 1u));
  return vec2f(floor(inside), fract(inside));
}

fn nearest_cells(pixel: vec2u) -> NearestCells {
  let columns = settings.areas.columns;
  let across = cell_before(pixel.x, columns);
  let down = cell_before(pixel.y, settings.areas.rows);
  let left = u32(across.x);
  let right = min(left + 1u, columns - 1u);
  let top = u32(down.x) * columns;
  let bottom = min(u32(down.x) + 1u, settings.areas.rows - 1u) * columns;
  return NearestCells(
    top + left,
    bottom + left,
    top + right,
    bottom + right,
    across.y,
    down.y,
  );
}

// The slope and the offset of each of those cells' lines.
struct NearestLines {
  top_left: vec2f,
  bottom_left: vec2f,
  top_right: vec2f,
  bottom_right: vec2f,
}

// How bright the area around a pixel is, in stops, from how bright the pixel itself is.
fn smooth_stops(cells: NearestCells, lines: NearestLines, pixel_stops: f32) -> f32 {
  let line = mix(
    mix(lines.top_left, lines.bottom_left, cells.down),
    mix(lines.top_right, lines.bottom_right, cells.down),
    cells.across,
  );
  return line.x * pixel_stops + line.y;
}
