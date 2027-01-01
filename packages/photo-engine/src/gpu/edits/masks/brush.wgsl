// How strongly a brush has painted a pixel, as `brush.rs` works it out. `brush_tiles.rs` cuts the photo
// into tiles and lists the dabs that reach each, so a pixel goes only through those of its own tile.

// How many pixels wide and high a tile is.
override TILE_EDGE: u32;

// The fields are those of `PlacedDab` in `brush.rs`.
struct Dab {
  center_x: f32,
  center_y: f32,
  radius: f32,
  center_part: f32,
  softness: f32,
  deposit: f32,
  density: f32,
  unused: u32,
}

// Where the numbers of the dabs that reach a tile are, in the order they were painted.
struct DabsOfTile {
  first: u32,
  count: u32,
}

// Those of all brushes, after each other.
@group(0) @binding(7) var<storage, read> dabs: array<Dab>;
@group(0) @binding(8) var<storage, read> tiles: array<DabsOfTile>;
@group(0) @binding(9) var<storage, read> dab_numbers: array<u32>;

// How strong a dab is from 0, at its center, to 1, at its edge.
fn dab_strength(dab: Dab, distance: f32) -> f32 {
  let strength = 1.0 - smoothstep(dab.center_part, 1.0, distance);
  return strength * (1.0 - dab.softness + dab.softness * strength * strength);
}

// `first_tile` is where the brush's own tiles start.
fn brush_strength(first_tile: u32, pixel: vec2u) -> f32 {
  let tiles_in_row = (settings.photo.width + TILE_EDGE - 1u) / TILE_EDGE;
  let place = pixel / TILE_EDGE;
  let tile = tiles[first_tile + place.y * tiles_in_row + place.x];
  let middle = vec2f(pixel) + 0.5;
  var strength = 0.0;
  for (var index = 0u; index < tile.count; index++) {
    let dab = dabs[dab_numbers[tile.first + index]];
    let distance = length(middle - vec2f(dab.center_x, dab.center_y)) / dab.radius;
    strength += (dab.density - strength) * dab.deposit * dab_strength(dab, distance);
  }
  return strength;
}
