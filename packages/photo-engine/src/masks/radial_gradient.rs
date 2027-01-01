//! A radial gradient: an ellipse, turned by an angle, with a soft edge.
//!
//! Lightroom records two corners of the box around the ellipse, as it does for a crop: `left, top`
//! and `right, bottom` are where the box's own corners lie on the photo once it is turned. So a wide,
//! flat ellipse turned counterclockwise can have its `bottom` above its `top`. The box's real size
//! comes from turning the line between the corners back. `crop.rs` has a drawing.

use crate::slider::read_one_way_slider;
use crate::smooth_step::smooth_step;

/// How far outside the ellipse the softest edge reaches, as a part of its size. Most of the fade is
/// inside, where a feather of 100 reaches the center. An estimate, to be tuned against Lightroom.
const FADE_OUTSIDE: f32 = 0.1;
/// The least fade, in pixels, so that a hard edge isn't jagged.
const LEAST_FADE_PIXELS: f64 = 1.0;
/// How near to its ends the midpoint can go. At the very end, there would be no fade left.
const MIDPOINTS: (f32, f32) = (0.05, 0.95);

/// An ellipse on a photo.
pub struct RadialGradient {
  /// The center, in pixels.
  pub center: (f32, f32),
  /// How far across and down a pixel is from the center, turned back and measured in the ellipse's
  /// own width and height, for each pixel to the right.
  pub per_column: (f32, f32),
  /// The same for each pixel down.
  pub per_row: (f32, f32),
  /// How far out the fade begins. The center is 0, and the ellipse itself is 1.
  pub fade_start: f32,
  /// How far out it ends.
  pub fade_end: f32,
  /// Bends the fade so that it is halfway at the midpoint. 1 leaves it as it is.
  pub fade_power: f32,
}

impl RadialGradient {
  /// `corners` are the box's top left and bottom right ones, across and down, as fractions of the
  /// photo's `size` in pixels. `angle` is in degrees, clockwise. `feather` and `midpoint` go from 0
  /// to 100.
  pub fn new(
    corners: [(f64, f64); 2],
    angle: f64,
    feather: f64,
    midpoint: f64,
    (width, height): (f64, f64),
  ) -> Self {
    let [(left, top), (right, bottom)] = corners;
    let (sin, cos) = angle.to_radians().sin_cos();
    let (across, down) = ((right - left) * width, (bottom - top) * height);
    // Half the box's sides, and not 0 even if the corners are the same. An ellipse has no first and
    // last corner, so it doesn't matter if they are swapped.
    let radius_x = (across * cos + down * sin).abs().max(f64::EPSILON) / 2.0;
    let radius_y = (down * cos - across * sin).abs().max(f64::EPSILON) / 2.0;

    let feather = read_one_way_slider(Some(feather), 0.0);
    let least_fade = (LEAST_FADE_PIXELS / radius_x.min(radius_y)).min(1.0) as f32;
    let fade_end = 1.0 + feather * FADE_OUTSIDE;
    let midpoint = read_one_way_slider(Some(midpoint), 0.0).clamp(MIDPOINTS.0, MIDPOINTS.1);
    Self {
      center: (
        ((left + right) / 2.0 * width) as f32,
        ((top + bottom) / 2.0 * height) as f32,
      ),
      per_column: ((cos / radius_x) as f32, (-sin / radius_y) as f32),
      per_row: ((sin / radius_x) as f32, (cos / radius_y) as f32),
      fade_start: (1.0 - feather).min(fade_end - least_fade),
      fade_end,
      fade_power: 0.5_f32.ln() / midpoint.ln(),
    }
  }

  /// Writes how strongly each pixel of row `y` is inside.
  pub fn fill_row(&self, y: usize, strengths: &mut [f32]) {
    let down = y as f32 + 0.5 - self.center.1;
    for (x, strength) in strengths.iter_mut().enumerate() {
      let across = x as f32 + 0.5 - self.center.0;
      let distance = (across * self.per_column.0 + down * self.per_row.0)
        .hypot(across * self.per_column.1 + down * self.per_row.1);
      *strength = 1.0 - self.fade(distance);
    }
  }

  /// How much of the strength is gone at a distance from the center, from 0 to 1.
  fn fade(&self, distance: f32) -> f32 {
    if self.fade_power == 1.0 {
      return smooth_step(self.fade_start, self.fade_end, distance);
    }
    let progress = (distance - self.fade_start) / (self.fade_end - self.fade_start);
    smooth_step(0.0, 1.0, progress.clamp(0.0, 1.0).powf(self.fade_power))
  }
}
