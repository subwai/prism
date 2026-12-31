//! Brightness in stops, as photographers measure it: each stop is a doubling of the light, and 0 is
//! white. Middle grey is at about -2.5.

use crate::working_space::luminance;

/// Everything darker counts as this dark, as black itself is endlessly many stops down.
const DARKEST_STOPS: f32 = -12.0;

/// Writes how bright each color of a row is, in stops.
pub fn measure_stops(row: &[[f32; 3]], stops: &mut [f32]) {
  for (color, stops) in row.iter().zip(stops) {
    *stops = luminance(*color).log2().max(DARKEST_STOPS);
  }
}
