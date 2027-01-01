//! Cuts the photo into small square tiles, and lists the dabs of a brush that reach each.
//!
//! The processor goes through the dabs one by one and paints the pixels under each. The graphics card
//! goes through the pixels instead, all at once, and a brush can have thousands of dabs. With these
//! lists, a pixel reads only the few that can reach it.

use super::super::image_places::ImagePlace;
use crate::masks::brush::{Brush, PlacedDab};
use bytemuck::{Pod, Zeroable};
use std::ops::Range;

/// How many pixels wide and high a tile is.
pub const TILE_EDGE: u32 = 16;
/// The most memory the lists of a photo can take, in bytes: 128 MB, which fits in one buffer of any
/// card. 5,000 dabs as wide as a tenth of a 24-megapixel photo take about a quarter of it.
const MOST_MEMORY: u64 = 128 << 20;

/// A dab as `brush.wgsl` declares it. The fields are those of `PlacedDab`.
#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
pub struct Dab {
  center_x: f32,
  center_y: f32,
  radius: f32,
  center_part: f32,
  softness: f32,
  deposit: f32,
  density: f32,
  unused: u32,
}

/// Where the numbers of the dabs that reach a tile are, in the order they were painted.
#[repr(C)]
#[derive(Clone, Copy, Default, Pod, Zeroable)]
pub struct DabsOfTile {
  first: u32,
  count: u32,
}

/// The tiles of all the brushes on a photo.
pub struct BrushTiles {
  /// How many tiles the photo is wide and high.
  columns: u32,
  rows: u32,
  /// The dabs of each brush, after each other.
  pub dabs: Vec<Dab>,
  /// The tiles of each brush, after each other. Those of one are row after row.
  pub tiles: Vec<DabsOfTile>,
  /// The places in `dabs` that the tiles list.
  pub dab_numbers: Vec<u32>,
}

/// The tiles a dab can reach: all that the box around it overlaps.
struct ReachedTiles {
  columns: Range<u32>,
  rows: Range<u32>,
}

impl BrushTiles {
  /// For a photo without a brush yet.
  pub fn new(photo: &ImagePlace) -> Self {
    Self {
      columns: photo.width.div_ceil(TILE_EDGE),
      rows: photo.height.div_ceil(TILE_EDGE),
      dabs: Vec::new(),
      tiles: Vec::new(),
      dab_numbers: Vec::new(),
    }
  }

  /// Adds a brush, and says where its first tile is. Fails if its lists would take too much memory, as
  /// with thousands of dabs as large as the photo. Those are for the processor.
  pub fn add(&mut self, brush: &Brush) -> Result<u32, String> {
    let (dabs, reached): (Vec<Dab>, Vec<ReachedTiles>) = brush
      .dabs
      .iter()
      .filter_map(|dab| Some((Dab::new(dab), self.reached_by(dab)?)))
      .unzip();
    self.check_fits(&reached)?;
    let (first_tile, first_dab) = (self.tiles.len(), self.dabs.len());
    self.dabs.extend(dabs);
    self.list_dabs(&reached, first_dab as u32);
    Ok(first_tile as u32)
  }

  /// `None` for a dab beside the photo.
  fn reached_by(&self, dab: &PlacedDab) -> Option<ReachedTiles> {
    let reached = ReachedTiles {
      columns: reached_along_edge(dab.center_x, dab.radius, self.columns),
      rows: reached_along_edge(dab.center_y, dab.radius, self.rows),
    };
    (reached.count() > 0).then_some(reached)
  }

  /// Checks that there is room for one more brush, whose dabs reach `reached`.
  fn check_fits(&self, reached: &[ReachedTiles]) -> Result<(), String> {
    let dabs = self.dabs.len() + reached.len();
    let tiles = self.tiles.len() as u64 + u64::from(self.columns) * u64::from(self.rows);
    let listed =
      self.dab_numbers.len() as u64 + reached.iter().map(ReachedTiles::count).sum::<u64>();
    let memory = dabs as u64 * size_of::<Dab>() as u64
      + tiles * size_of::<DabsOfTile>() as u64
      + listed * size_of::<u32>() as u64;
    if memory > MOST_MEMORY {
      return Err(format!(
        "the brushes of the masks, with {dabs} dabs, cover too much of the photo."
      ));
    }
    Ok(())
  }

  /// Adds the tiles of one brush. `reached` is what each of its dabs reaches, and `first_dab` the number
  /// of the first.
  fn list_dabs(&mut self, reached: &[ReachedTiles], first_dab: u32) {
    let first_tile = self.tiles.len();
    let tile_count = self.columns as usize * self.rows as usize;
    self
      .tiles
      .resize(first_tile + tile_count, DabsOfTile::default());
    let tiles = &mut self.tiles[first_tile..];

    for tile in reached.iter().flat_map(|dab| dab.places(self.columns)) {
      tiles[tile].count += 1;
    }
    // Now that each tile's count is known, their lists can go one after the other. The counts start
    // again from 0, to say how much of each list is written.
    let mut next = self.dab_numbers.len() as u32;
    for tile in &mut *tiles {
      tile.first = next;
      next += std::mem::take(&mut tile.count);
    }
    self.dab_numbers.resize(next as usize, 0);
    for (number, dab) in (first_dab..).zip(reached) {
      for tile in dab.places(self.columns) {
        let tile = &mut tiles[tile];
        self.dab_numbers[(tile.first + tile.count) as usize] = number;
        tile.count += 1;
      }
    }
  }
}

impl ReachedTiles {
  fn count(&self) -> u64 {
    self.columns.len() as u64 * self.rows.len() as u64
  }

  /// The places of the tiles, in a photo of `columns` tiles a row.
  fn places(&self, columns: u32) -> impl Iterator<Item = usize> {
    self.rows.clone().flat_map(move |row| {
      let row_start = (row * columns) as usize;
      row_start + self.columns.start as usize..row_start + self.columns.end as usize
    })
  }
}

/// Which of the `tile_count` tiles along one edge of the photo a dab reaches, from its center and radius
/// in pixels.
fn reached_along_edge(center: f32, radius: f32, tile_count: u32) -> Range<u32> {
  let edge = TILE_EDGE as f32;
  // Rust's conversion keeps numbers below 0 at 0.
  let first = ((center - radius) / edge) as u32;
  let end = (((center + radius) / edge).ceil() as u32).min(tile_count);
  first.min(end)..end
}

impl Dab {
  fn new(dab: &PlacedDab) -> Self {
    Self {
      center_x: dab.center_x,
      center_y: dab.center_y,
      radius: dab.radius,
      center_part: dab.center_part,
      softness: dab.softness,
      deposit: dab.deposit,
      density: dab.density,
      unused: 0,
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::adjustments::BrushDab;

  /// Not a whole number of tiles either way.
  const SIZE: (u32, u32) = (300, 200);

  fn dab(center_x: f64, center_y: f64, radius: f64) -> BrushDab {
    BrushDab {
      center_x,
      center_y,
      radius,
      feather: 50.0,
      flow: None,
      density: None,
    }
  }

  fn brush_of(dabs: &[BrushDab]) -> Brush {
    Brush::new(dabs, (f64::from(SIZE.0), f64::from(SIZE.1)))
  }

  /// The numbers of the dabs listed for the tile with a pixel, for the brush whose tiles start at
  /// `first_tile`.
  fn listed_at(tiles: &BrushTiles, first_tile: u32, (x, y): (u32, u32)) -> &[u32] {
    let place = first_tile + y / TILE_EDGE * tiles.columns + x / TILE_EDGE;
    let DabsOfTile { first, count } = tiles.tiles[place as usize];
    &tiles.dab_numbers[first as usize..][..count as usize]
  }

  #[test]
  fn lists_every_dab_that_reaches_a_pixel_in_the_order_they_were_painted() {
    let dabs: Vec<BrushDab> = (0..200)
      .map(|number| {
        let part = f64::from(number) / 200.0;
        dab(part * 1.2 - 0.1, (part * 7.0).fract(), 0.01 + part / 10.0)
      })
      .collect();
    let brush = brush_of(&dabs);
    let mut tiles = BrushTiles::new(&ImagePlace::whole(SIZE));
    let first_tile = tiles.add(&brush).unwrap();
    for (x, y) in (0..SIZE.0).flat_map(|x| (0..SIZE.1).map(move |y| (x, y))) {
      let listed = listed_at(&tiles, first_tile, (x, y));
      assert!(listed.is_sorted());
      let reaches = |dab: &&Dab| {
        let (across, down) = (x as f32 + 0.5 - dab.center_x, y as f32 + 0.5 - dab.center_y);
        across.hypot(down) < dab.radius
      };
      let missing = (tiles.dabs.iter().filter(reaches).count())
        - (listed.iter().map(|number| &tiles.dabs[*number as usize]))
          .filter(reaches)
          .count();
      assert_eq!(missing, 0, "at {x}, {y}");
    }
  }

  #[test]
  fn keeps_brushes_apart_and_leaves_out_dabs_beside_the_photo() {
    let mut tiles = BrushTiles::new(&ImagePlace::whole(SIZE));
    let empty = tiles.add(&brush_of(&[])).unwrap();
    let left = tiles.add(&brush_of(&[dab(-3.0, 0.5, 0.1), dab(0.0, 0.5, 0.1)]));
    let right = tiles.add(&brush_of(&[dab(1.0, 0.5, 0.1)])).unwrap();
    let left = left.unwrap();
    assert_eq!(tiles.dabs.len(), 2);
    let (at_left, at_right) = ((0, 100), (299, 100));
    assert!(listed_at(&tiles, empty, at_left).is_empty());
    assert_eq!(listed_at(&tiles, left, at_left), [0]);
    assert!(listed_at(&tiles, left, at_right).is_empty());
    assert!(listed_at(&tiles, right, at_left).is_empty());
    assert_eq!(listed_at(&tiles, right, at_right), [1]);
  }

  #[test]
  fn refuses_brushes_that_would_fill_the_memory() {
    let size = (6000, 4000);
    let dabs: Vec<BrushDab> = (0..1000).map(|_| dab(0.5, 0.5, 2.0)).collect();
    let brush = Brush::new(&dabs, (f64::from(size.0), f64::from(size.1)));
    let mut tiles = BrushTiles::new(&ImagePlace::whole(size));
    assert!(tiles.add(&brush).is_err());
    assert!(tiles.dab_numbers.is_empty());
  }
}
