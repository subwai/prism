//! Clarity: makes detail in the middle tones stand out, or softens it.

use crate::brightness_stops::{StopsRoom, measure_stops};
use crate::fast_math::fast_exp2;
use crate::guided_filter::{GuidedFilter, WindowMeans};
use crate::smooth_step::smooth_step;

/// How much stronger clarity at 100 makes detail, and how much weaker at -100. Under 1, so detail is
/// never lost altogether.
pub const STRENGTH: f32 = 0.6;
/// Differences in brightness well below this many stops are detail, and ones above it are edges,
/// which stay as they are. An edge that got stronger would have a halo.
pub const DETAIL_STOPS: f32 = 0.8;
/// Between these many stops below white, clarity fades in from the darkest tones.
pub const DARK_END: (f32, f32) = (-9.0, -5.0);
/// And between these, it fades out towards white.
pub const BRIGHT_END: (f32, f32) = (-1.0, 0.0);

/// Clarity, made ready for any photo.
pub struct Clarity {
  /// From -1 to 1.
  pub amount: f32,
}

impl Clarity {
  /// `amount` goes from -1 to 1. `None` if it is 0.
  pub fn new(amount: f32) -> Option<Self> {
    (amount != 0.0).then_some(Self { amount })
  }

  /// Finds the areas of a photo that `brightness` was measured in: the photo without its detail.
  pub fn find_areas(&self, brightness: &WindowMeans) -> GuidedFilter {
    GuidedFilter::fit(brightness, DETAIL_STOPS)
  }

  /// Applies it to `row`, a row or part of one in the photo `areas` were found in, whose first pixel is
  /// at `start`, across and down.
  pub fn apply_to_row(
    &self,
    start: (usize, usize),
    row: &mut [[f32; 3]],
    areas: &GuidedFilter,
    room: &mut StopsRoom,
  ) {
    let pixel_stops = &mut room.pixels[..row.len()];
    let area_stops = &mut room.areas[..row.len()];
    measure_stops(row, pixel_stops);
    area_stops.copy_from_slice(pixel_stops);
    areas.smooth_row(start, area_stops);
    for ((color, stops), area) in row.iter_mut().zip(pixel_stops).zip(area_stops) {
      let in_middle_tones = smooth_step(DARK_END.0, DARK_END.1, *area)
        * (1.0 - smooth_step(BRIGHT_END.0, BRIGHT_END.1, *area));
      let gain = fast_exp2(self.amount * STRENGTH * in_middle_tones * (*stops - *area));
      *color = color.map(|value| value * gain);
    }
  }
}
