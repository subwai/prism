//! Lightroom's tone curves: the sliders that shape a curve, the points it is drawn through, and the
//! separate curves for red, green and blue.
//!
//! A curve is drawn on a grid whose scale is that of stored sRGB values, where equal steps look
//! equally large. So light is put on that scale, through the curve, and back.

mod monotone_spline;

use crate::adjustments::{CurvePoint, CurvesAdjustment, ParametricCurve};
use crate::curve_table::CurveTable;
use crate::slider::{check_numbers, read_one_way_slider, read_slider};
use crate::srgb_curve::{decode_light, encode_light};
use monotone_spline::MonotoneSpline;

/// The end of the grid points are placed on.
const GRID_END: f64 = 255.0;

/// How far a slider at 100 moves the middle of its part of the tones, as a fraction of the way to
/// the middle of the next part. Under half, so two sliders pulled together never cross.
const SLIDER_REACH: f64 = 0.45;
/// Where the parts of the tones meet, in percent, when the photo doesn't say.
const DEFAULT_SPLITS: [f64; 3] = [25.0, 50.0, 75.0];

/// Checks what can be checked without the photo.
pub fn check_curves(curves: &CurvesAdjustment) -> Result<(), String> {
  if let Some(parametric) = &curves.parametric {
    check_numbers("tone curve", &parametric_values(parametric))?;
  }
  for points in [&curves.rgb, &curves.red, &curves.green, &curves.blue]
    .into_iter()
    .flatten()
  {
    if points.is_empty() {
      return Err("A tone curve must have points.".into());
    }
    for (input, output) in points {
      check_numbers("tone curve", &[Some(*input), Some(*output)])?;
    }
  }
  Ok(())
}

/// The tone curves, made ready for any photo. A curve that is straight or left out is `None`.
pub struct CurvesChange {
  /// The curve for all channels, which keeps hues.
  all_channels: Option<CurveTable>,
  /// The curves for red, green and blue, which shift hues, as that is what they are for.
  single_channels: [Option<CurveTable>; 3],
}

impl CurvesChange {
  /// `None` if every curve is straight or left out.
  pub fn new(curves: &CurvesAdjustment) -> Option<Self> {
    let from_sliders = curves.parametric.as_ref().and_then(curve_from_sliders);
    let from_points = curves.rgb.as_deref().and_then(curve_from_points);
    let change = Self {
      // Joined into one table, so each pixel is looked up once.
      all_channels: (from_sliders.is_some() || from_points.is_some())
        .then(|| tabulate(&[from_sliders, from_points])),
      single_channels: [&curves.red, &curves.green, &curves.blue].map(|points| {
        let curve = points.as_deref().and_then(curve_from_points)?;
        Some(tabulate(&[Some(curve)]))
      }),
    };
    let changes_something =
      change.all_channels.is_some() || change.single_channels.iter().any(Option::is_some);
    changes_something.then_some(change)
  }

  /// Applies the curves to the colors of a row.
  pub fn apply_to_row(&self, row: &mut [[f32; 3]]) {
    if let Some(curve) = &self.all_channels {
      for color in &mut *row {
        *color = curve.output_keeping_hue(*color);
      }
    }
    for (channel, curve) in self.single_channels.iter().enumerate() {
      if let Some(curve) = curve {
        for color in &mut *row {
          color[channel] = curve.output(color[channel]);
        }
      }
    }
  }
}

/// Makes a table for light out of curves drawn on the grid, each applied to the one before's result.
fn tabulate(curves: &[Option<MonotoneSpline>]) -> CurveTable {
  CurveTable::new(1.0, |light| {
    let tone = curves
      .iter()
      .flatten()
      .fold(encode_light(f64::from(light)), |tone, curve| {
        curve.value_at(tone)
      });
    decode_light(tone) as f32
  })
}

/// The curve through `points`, or `None` if it is the straight line that changes nothing.
fn curve_from_points(points: &[CurvePoint]) -> Option<MonotoneSpline> {
  let mut points: Vec<CurvePoint> = points
    .iter()
    .map(|(input, output)| (to_fraction(*input), to_fraction(*output)))
    .collect();
  points.sort_by(|(one, _), (other, _)| one.total_cmp(other));
  points.dedup_by_key(|(input, _)| *input);

  let reaches_both_ends = points.first() == Some(&(0.0, 0.0)) && points.last() == Some(&(1.0, 1.0));
  let is_straight = reaches_both_ends && points.iter().all(|(input, output)| input == output);
  (!is_straight).then(|| MonotoneSpline::through(&points))
}

fn to_fraction(grid_value: f64) -> f64 {
  grid_value.clamp(0.0, GRID_END) / GRID_END
}

/// The curve the sliders make, or `None` if they are all at 0.
///
/// The three splits divide the tones into four parts, one for each slider. A slider moves the middle
/// of its part up or down, and the curve goes smoothly through the four middles.
fn curve_from_sliders(parametric: &ParametricCurve) -> Option<MonotoneSpline> {
  let sliders = [
    parametric.shadows,
    parametric.darks,
    parametric.lights,
    parametric.highlights,
  ]
  .map(|value| f64::from(read_slider(value)));
  if sliders == [0.0; 4] {
    return None;
  }

  let [first, second, third] = splits(parametric);
  let middles = [
    first / 2.0,
    (first + second) / 2.0,
    (second + third) / 2.0,
    (third + 1.0) / 2.0,
  ];
  let mut points = vec![(0.0, 0.0)];
  for (part, slider) in sliders.into_iter().enumerate() {
    let middle = middles[part];
    let below = if part == 0 { 0.0 } else { middles[part - 1] };
    let above = middles.get(part + 1).copied().unwrap_or(1.0);
    let room = (middle - below).min(above - middle);
    points.push((middle, middle + slider * SLIDER_REACH * room));
  }
  points.push((1.0, 1.0));
  // Splits at the same place, or at an end, leave a part without any tones.
  points.dedup_by_key(|(input, _)| *input);
  Some(MonotoneSpline::through(&points))
}

/// Where the parts of the tones meet, from 0 to 1, in order.
fn splits(parametric: &ParametricCurve) -> [f64; 3] {
  let [shadow, midtone, highlight] = DEFAULT_SPLITS;
  let mut splits = [
    read_one_way_slider(parametric.shadow_split, shadow),
    read_one_way_slider(parametric.midtone_split, midtone),
    read_one_way_slider(parametric.highlight_split, highlight),
  ]
  .map(f64::from);
  splits.sort_by(f64::total_cmp);
  splits
}

fn parametric_values(parametric: &ParametricCurve) -> [Option<f64>; 7] {
  [
    parametric.shadows,
    parametric.darks,
    parametric.lights,
    parametric.highlights,
    parametric.shadow_split,
    parametric.midtone_split,
    parametric.highlight_split,
  ]
}
