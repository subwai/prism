//! Clarity: makes detail in the middle tones stand out, or softens it.

use crate::LinearImage;
use crate::brightness_stops::measure_stops;
use crate::guided_filter::GuidedFilter;
use crate::image_rows::row_at;
use crate::smooth_step::smooth_step;

/// How much stronger clarity at 100 makes detail, and how much weaker at -100. Under 1, so detail is
/// never lost altogether.
const STRENGTH: f32 = 0.6;
/// Differences in brightness well below this many stops are detail, and ones above it are edges,
/// which stay as they are. An edge that got stronger would have a halo.
const DETAIL_STOPS: f32 = 0.8;
/// Between these many stops below white, clarity fades in from the darkest tones.
const DARK_END: (f32, f32) = (-9.0, -5.0);
/// And between these, it fades out towards white.
const BRIGHT_END: (f32, f32) = (-1.0, 0.0);

/// Clarity, made ready for any photo.
pub struct Clarity {
  /// From -1 to 1.
  amount: f32,
}

impl Clarity {
  /// `amount` goes from -1 to 1. `None` if it is 0.
  pub fn new(amount: f32) -> Option<Self> {
    (amount != 0.0).then_some(Self { amount })
  }

  /// Finds the areas of `image`: the photo without its detail.
  pub fn find_areas(&self, image: &LinearImage) -> GuidedFilter {
    let (width, height) = (image.width() as usize, image.height() as usize);
    GuidedFilter::fit(width, height, DETAIL_STOPS, |y, stops| {
      measure_stops(row_at(image, y), stops);
    })
  }

  /// Applies it to `row`, which is row `y` of the photo `areas` were found in.
  pub fn apply_to_row(&self, y: usize, row: &mut [[f32; 3]], areas: &GuidedFilter) {
    let mut stops = vec![0.0; row.len()];
    measure_stops(row, &mut stops);
    let mut area_stops = stops.clone();
    areas.smooth_row(y, &mut area_stops);
    for ((color, stops), area) in row.iter_mut().zip(&stops).zip(&area_stops) {
      let in_middle_tones = smooth_step(DARK_END.0, DARK_END.1, *area)
        * (1.0 - smooth_step(BRIGHT_END.0, BRIGHT_END.1, *area));
      let gain = (self.amount * STRENGTH * in_middle_tones * (stops - area)).exp2();
      *color = color.map(|value| value * gain);
    }
  }
}
