//! A smooth curve through points that never overshoots them: between two points it only rises, only
//! falls or stays level, as they do. An ordinary spline could dip below black between two dark
//! points. This is the method of Fritsch and Carlson.

/// A smooth curve through points.
pub struct MonotoneSpline {
  /// In the order of their inputs.
  points: Vec<SplinePoint>,
}

struct SplinePoint {
  input: f64,
  output: f64,
  /// How steeply the curve rises where it goes through the point.
  slope: f64,
}

impl MonotoneSpline {
  /// Makes the curve through `points`, at least one, each an input and its output. The inputs must
  /// be in order, without two the same.
  pub fn through(points: &[(f64, f64)]) -> Self {
    let slopes = slopes_at(points);
    let points = points
      .iter()
      .zip(slopes)
      .map(|(&(input, output), slope)| SplinePoint {
        input,
        output,
        slope,
      })
      .collect();
    Self { points }
  }

  /// The curve's output for `input`. Before the first point and after the last it stays level.
  pub fn value_at(&self, input: f64) -> f64 {
    let next = self.points.partition_point(|point| point.input <= input);
    if next == 0 {
      return self.points[0].output;
    }
    let from = &self.points[next - 1];
    let Some(to) = self.points.get(next) else {
      return from.output;
    };
    // A cubic Hermite curve: the one with the right heights and slopes at both of its ends.
    let width = to.input - from.input;
    let t = (input - from.input) / width;
    let (t2, t3) = (t * t, t * t * t);
    (2.0 * t3 - 3.0 * t2 + 1.0) * from.output
      + (t3 - 2.0 * t2 + t) * width * from.slope
      + (3.0 * t2 - 2.0 * t3) * to.output
      + (t3 - t2) * width * to.slope
  }
}

/// How steeply the curve goes through each point: as steeply as the lines beside it do on average,
/// but less where that would make it overshoot.
fn slopes_at(points: &[(f64, f64)]) -> Vec<f64> {
  let lines: Vec<f64> = points
    .windows(2)
    .map(|pair| (pair[1].1 - pair[0].1) / (pair[1].0 - pair[0].0))
    .collect();
  let (Some(first), Some(last)) = (lines.first(), lines.last()) else {
    // A single point: the curve is level.
    return vec![0.0; points.len()];
  };

  let mut slopes = vec![*first];
  slopes.extend(lines.windows(2).map(|pair| {
    let turns_around = pair[0] * pair[1] <= 0.0;
    if turns_around {
      0.0
    } else {
      (pair[0] + pair[1]) / 2.0
    }
  }));
  slopes.push(*last);

  for (index, line) in lines.iter().enumerate() {
    if *line == 0.0 {
      continue;
    }
    // Fritsch and Carlson proved the curve can't overshoot if the two slopes, compared with the
    // line's, lie within a circle of radius 3.
    let size = (slopes[index] / line).hypot(slopes[index + 1] / line);
    if size > 3.0 {
      slopes[index] *= 3.0 / size;
      slopes[index + 1] *= 3.0 / size;
    }
  }
  slopes
}
