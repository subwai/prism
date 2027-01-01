//! Brightness in stops, as photographers measure it: each stop is a doubling of the light, and 0 is
//! white. Middle grey is at about -2.5.

use crate::LinearImage;
use crate::fast_math::fast_log2;
use crate::guided_filter::WindowMeans;
use crate::image_rows::{PIXELS_AT_ONCE, row_at};
use crate::scene_light::restore_scene_light;
use crate::working_space::luminance;

/// Everything darker counts as this dark, as black itself is endlessly many stops down.
pub const DARKEST_STOPS: f32 = -12.0;

/// Room for the brightness of a row's pixels, kept from row to row so that they needn't allocate it.
pub struct StopsRoom {
  /// How bright each pixel is.
  pub pixels: Vec<f32>,
  /// How bright the area around it is.
  pub areas: Vec<f32>,
}

impl StopsRoom {
  /// For rows of `width` pixels.
  pub fn new(width: usize) -> Self {
    Self {
      pixels: vec![0.0; width],
      areas: vec![0.0; width],
    }
  }
}

/// Writes how bright each color of a row is, in stops.
pub fn measure_stops(row: &[[f32; 3]], stops: &mut [f32]) {
  for (color, stops) in row.iter().zip(stops) {
    *stops = fast_log2(luminance(*color)).max(DARKEST_STOPS);
  }
}

/// Measures how bright each area of `image` is, in stops, for a guided filter to find its edges.
pub fn measure_areas(image: &LinearImage) -> WindowMeans {
  let (width, height) = (image.width() as usize, image.height() as usize);
  WindowMeans::measure(width, height, |y, stops| {
    measure_stops(row_at(image, y), stops);
  })
}

/// The same for the scene's light in `image`, which is a finished photo.
pub fn measure_scene_areas(image: &LinearImage) -> WindowMeans {
  let (width, height) = (image.width() as usize, image.height() as usize);
  WindowMeans::measure(width, height, |y, stops| {
    let mut scene_light = [[0.0; 3]; PIXELS_AT_ONCE];
    let rows = row_at(image, y).chunks(PIXELS_AT_ONCE);
    for (colors, stops) in rows.zip(stops.chunks_mut(PIXELS_AT_ONCE)) {
      let scene_light = &mut scene_light[..colors.len()];
      scene_light.copy_from_slice(colors);
      restore_scene_light(scene_light);
      measure_stops(scene_light, stops);
    }
  })
}
