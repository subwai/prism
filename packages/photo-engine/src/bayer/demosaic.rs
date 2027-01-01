//! Works out the two colors each pixel of a Bayer sensor didn't record, on the processor.
//!
//! At full size, that is the method of Malvar, He and Cutler ("High-quality linear interpolation for
//! demosaicing of Bayer-patterned color images", 2004). It takes the mean of the nearest pixels with the
//! missing color, and corrects it by how much the pixel's own color differs from its neighbors of that
//! same color, as edges are mostly in the same place in all three. At half size, every 2 × 2 pixels have
//! all three colors already.

use super::blown_out::to_working_space;
use super::{BayerMosaic, mirror_into, place_in_pattern};
use crate::LinearImage;
use crate::image_rows::{PIXELS_AT_ONCE, change_rows, change_rows_with_room};

/// How many pixels away the method looks, in each direction.
const REACH: usize = 2;
/// The color of half the filters.
const GREEN: usize = 1;
/// The numbers of red and blue added up, so one taken from it leaves the other.
const RED_AND_BLUE: usize = 2;

/// How much the pixels around a red or blue one count for its green. Each set of weights adds up to 1.
pub struct GreenFilter;

impl GreenFilter {
  pub const CENTER: f32 = 4.0 / 8.0;
  /// Each of the four pixels beside it, which are green.
  pub const NEAR: f32 = 2.0 / 8.0;
  /// Each of the four two pixels away, which have its own color.
  pub const FAR: f32 = -1.0 / 8.0;
}

/// The same for a green pixel's red or blue, which two of its neighbors on a line have.
pub struct AlongFilter;

impl AlongFilter {
  pub const CENTER: f32 = 5.0 / 8.0;
  /// Each of the two neighbors with that color.
  pub const NEAR: f32 = 4.0 / 8.0;
  /// Each of the four at its corners, which are green.
  pub const CORNER: f32 = -1.0 / 8.0;
  /// Each of the two green ones two pixels away, on the same line as the neighbors.
  pub const FAR_ALONG: f32 = -1.0 / 8.0;
  /// And on the line across it.
  pub const FAR_ACROSS: f32 = 0.5 / 8.0;
}

/// The same for the blue of a red pixel, or the red of a blue one, which the pixels at its corners have.
pub struct OppositeFilter;

impl OppositeFilter {
  pub const CENTER: f32 = 6.0 / 8.0;
  pub const CORNER: f32 = 2.0 / 8.0;
  pub const FAR: f32 = -1.5 / 8.0;
}

/// Gives every pixel all three colors, in the working space.
pub fn demosaic(mosaic: &BayerMosaic) -> LinearImage {
  let mut photo = LinearImage::new(mosaic.width, mosaic.height);
  let brightest = mosaic.brightest_color();
  change_rows_with_room(
    &mut photo,
    || NearbyRows::new(mosaic.width as usize),
    |rows, y, colors| {
      rows.load(mosaic, y);
      let filters = [0, 1].map(|x| mosaic.filters[place_in_pattern(x, y)]);
      let mut lights = [[0.0; 3]; PIXELS_AT_ONCE];
      for (part, colors) in colors.chunks_mut(PIXELS_AT_ONCE).enumerate() {
        let lights = &mut lights[..colors.len()];
        rows.fill_in_colors(part * PIXELS_AT_ONCE, filters, lights);
        for (color, light) in colors.iter_mut().zip(&*lights) {
          // The corrections can go a little past black, and past the brightest the sensor records.
          let light = std::array::from_fn(|channel| light[channel].clamp(0.0, brightest[channel]));
          *color = to_working_space(&mosaic.to_working_space, &brightest, light);
        }
      }
    },
  );
  photo
}

/// Makes one pixel of every 2 × 2, in the working space.
pub fn demosaic_at_half_size(mosaic: &BayerMosaic) -> LinearImage {
  let (width, height) = mosaic.developed_size(true);
  let mut photo = LinearImage::new(width, height);
  let brightest = mosaic.brightest_color();
  change_rows(&mut photo, |y, colors| {
    for (x, color) in colors.iter_mut().enumerate() {
      let mut light = [0.0; 3];
      for (place, filter) in mosaic.filters.into_iter().enumerate() {
        // An edge of an odd length has no second pixel at its end.
        let column = mirror_into((x * 2 + place % 2) as isize, mosaic.width as usize);
        let row = mirror_into((y * 2 + place / 2) as isize, mosaic.height as usize);
        light[filter] += mosaic.light_at(column, row);
      }
      // Two pixels recorded green.
      light[GREEN] /= 2.0;
      *color = to_working_space(&mosaic.to_working_space, &brightest, light);
    }
  });
  photo
}

/// The light in a row and the ones around it, with a few mirrored pixels at both ends. So no pixel needs to
/// look for its neighbors in another way. A thread keeps the memory from row to row.
struct NearbyRows {
  /// From the one `REACH` above to the one `REACH` below.
  rows: [Vec<f32>; 2 * REACH + 1],
}

impl NearbyRows {
  /// For rows of `width` pixels.
  fn new(width: usize) -> Self {
    Self {
      rows: std::array::from_fn(|_| vec![0.0; width + 2 * REACH]),
    }
  }

  /// Reads the rows around `y`.
  fn load(&mut self, mosaic: &BayerMosaic, y: usize) {
    for (index, lights) in self.rows.iter_mut().enumerate() {
      let row = (y + index) as isize - REACH as isize;
      mosaic.read_row(mirror_into(row, mosaic.height as usize), lights);
    }
  }

  /// Gives the pixels from `start` on all their colors. `filters` are the colors an even and an odd
  /// pixel of this row recorded.
  fn fill_in_colors(&self, start: usize, filters: [usize; 2], lights: &mut [[f32; 3]]) {
    // Slices of one length, so the compiler sees that no index can be past an end.
    let length = lights.len();
    let [two_above, above, row, below, two_below] = self
      .rows
      .each_ref()
      .map(|row| &row[start..][..length + 2 * REACH]);
    for (x, light) in lights.iter_mut().enumerate() {
      let center = row[x + 2];
      let beside = row[x + 1] + row[x + 3];
      let over_and_under = above[x + 2] + below[x + 2];
      let corners = above[x + 1] + above[x + 3] + below[x + 1] + below[x + 3];
      let far_beside = row[x] + row[x + 4];
      let far_over_and_under = two_above[x + 2] + two_below[x + 2];

      let own_color = filters[x % 2];
      light[own_color] = center;
      if own_color == GREEN {
        let along = |near: f32, far_along: f32, far_across: f32| {
          AlongFilter::CENTER * center
            + AlongFilter::NEAR * near
            + AlongFilter::CORNER * corners
            + AlongFilter::FAR_ALONG * far_along
            + AlongFilter::FAR_ACROSS * far_across
        };
        let color_beside = filters[(x + 1) % 2];
        light[color_beside] = along(beside, far_beside, far_over_and_under);
        light[RED_AND_BLUE - color_beside] = along(over_and_under, far_over_and_under, far_beside);
      } else {
        light[GREEN] = GreenFilter::CENTER * center
          + GreenFilter::NEAR * (beside + over_and_under)
          + GreenFilter::FAR * (far_beside + far_over_and_under);
        light[RED_AND_BLUE - own_color] = OppositeFilter::CENTER * center
          + OppositeFilter::CORNER * corners
          + OppositeFilter::FAR * (far_beside + far_over_and_under);
      }
    }
  }
}

impl BayerMosaic {
  /// The light a pixel recorded.
  fn light_at(&self, x: usize, y: usize) -> f32 {
    let value = self.values[y * self.width as usize + x];
    self.light_of(value, place_in_pattern(x, y))
  }

  /// The light that a number stands for, from a pixel at a `place` in the pattern. A full pixel of some
  /// sensors gives a little more than the brightest number.
  fn light_of(&self, value: u16, place: usize) -> f32 {
    ((f32::from(value) - self.black[place]) * self.gains[place]).clamp(0.0, self.brightest[place])
  }

  /// Writes the light of row `y`, with `REACH` mirrored pixels at both ends.
  fn read_row(&self, y: usize, lights: &mut [f32]) {
    let width = self.width as usize;
    let values = &self.values[y * width..][..width];
    let places = [0, 1].map(|x| place_in_pattern(x, y));
    for (lights, values) in lights[REACH..][..width].chunks_mut(2).zip(values.chunks(2)) {
      for ((light, value), place) in lights.iter_mut().zip(values).zip(places) {
        *light = self.light_of(*value, place);
      }
    }
    for outside in 1..=REACH {
      let (before, after) = (-(outside as isize), (width - 1 + outside) as isize);
      for x in [before, after] {
        lights[(x + REACH as isize) as usize] = self.light_at(mirror_into(x, width), y);
      }
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  /// The four ways cameras lay out the filters.
  const PATTERNS: [[usize; 4]; 4] = [[0, 1, 1, 2], [2, 1, 1, 0], [1, 0, 2, 1], [1, 2, 0, 1]];
  const BLACK: f32 = 100.0;
  const WHITE: f32 = 10_000.0;
  const UNCHANGED: [[f32; 3]; 3] = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];

  /// What a sensor records of a scene, which gives the red, green and blue at an `x` and `y`.
  fn record(
    (width, height): (u32, u32),
    filters: [usize; 4],
    scene: impl Fn(f32, f32) -> [f32; 3],
  ) -> BayerMosaic {
    let places = (0..height).flat_map(|y| (0..width).map(move |x| (x, y)));
    BayerMosaic {
      values: places
        .map(|(x, y)| {
          let color = filters[place_in_pattern(x as usize, y as usize)];
          (BLACK + scene(x as f32, y as f32)[color] * WHITE).round() as u16
        })
        .collect(),
      width,
      height,
      filters,
      black: [BLACK; 4],
      gains: [1.0 / WHITE; 4],
      brightest: [1.0; 4],
      to_working_space: UNCHANGED,
    }
  }

  fn assert_near(color: [f32; 3], expected: [f32; 3]) {
    let is_near = color
      .iter()
      .zip(expected)
      .all(|(one, other)| (one - other).abs() < 2e-4);
    assert!(is_near, "{color:?}, not {expected:?}");
  }

  #[test]
  fn keeps_an_even_color_up_to_every_edge() {
    for filters in PATTERNS {
      for color in [[0.4; 3], [0.9, 0.1, 0.0], [0.05, 0.2, 0.8]] {
        // Sizes that end in the middle of the pattern, too.
        for size in [(12, 8), (11, 7)] {
          let mosaic = record(size, filters, |_, _| color);
          let (full, half) = (demosaic(&mosaic), demosaic_at_half_size(&mosaic));
          assert_eq!(full.dimensions(), size);
          assert_eq!(half.dimensions(), (6, 4));
          for pixel in full.pixels().chain(half.pixels()) {
            assert_near(pixel.0, color);
          }
        }
      }
    }
  }

  #[test]
  fn keeps_grey_that_brightens_evenly() {
    for filters in PATTERNS {
      let mosaic = record((24, 16), filters, |x, y| [0.1 + x * 0.02 + y * 0.01; 3]);
      for (x, y, pixel) in demosaic(&mosaic).enumerate_pixels() {
        // The mirror images outside the edges don't go on brightening.
        if (2..22).contains(&x) && (2..14).contains(&y) {
          assert_near(pixel.0, [0.1 + x as f32 * 0.02 + y as f32 * 0.01; 3]);
        }
      }
      // The middle of 2 × 2 pixels, for green. Red and blue are from its corners.
      for (x, y, pixel) in demosaic_at_half_size(&mosaic).enumerate_pixels() {
        let middle = 0.1 + (x as f32 * 2.0 + 0.5) * 0.02 + (y as f32 * 2.0 + 0.5) * 0.01;
        assert!((pixel[GREEN] - middle).abs() < 2e-4);
        assert!((pixel[0] + pixel[2] - 2.0 * middle).abs() < 4e-4);
      }
    }
  }

  #[test]
  fn never_leaves_the_range_of_the_sensor_at_an_edge() {
    let mosaic = record((16, 16), PATTERNS[0], |x, _| {
      if x < 7.0 { [0.0; 3] } else { [1.0; 3] }
    });
    let photo = demosaic(&mosaic);
    assert!(photo.iter().all(|value| (0.0..=1.0).contains(value)));
  }
}
