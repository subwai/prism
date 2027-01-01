//! Crops and straightens an image the way Lightroom records it.
//!
//! Lightroom turns the crop's frame rather than the photo: `left, top` and `right, bottom` are the
//! frame's own top left and bottom right corners, as they lie on the photo once the frame is turned
//! clockwise by `angle`. So the frame's width isn't simply `right - left`:
//!
//! ```text
//!   left, top
//!      ◆───___
//!     ╱       ───___◇
//!    ╱   kept      ╱      The result is this frame turned back upright, so the photo
//!   ◇___          ╱       seems to turn counterclockwise.
//!       ───___   ╱
//!             ──◆
//!               right, bottom
//! ```

use crate::LinearImage;
use crate::adjustments::Crop;
use crate::image_rows::{change_rows, row_at};
use image::imageops;

/// The furthest Lightroom can turn a crop, in degrees either way.
const MAX_ANGLE: f64 = 45.0;

/// A crop's frame on an image, in pixels.
pub struct Frame {
  /// The size of the image it lies on.
  image_width: u32,
  image_height: u32,
  pub center_x: f64,
  pub center_y: f64,
  width: f64,
  height: f64,
  /// Sine of the clockwise angle.
  pub sin: f64,
  /// Cosine of the clockwise angle.
  pub cos: f64,
}

/// Checks what can be checked without the photo.
pub fn check_crop(crop: &Crop) -> Result<(), String> {
  let edges = [crop.top, crop.left, crop.bottom, crop.right];
  if !edges.iter().all(|edge| (0.0..=1.0).contains(edge)) {
    return Err("The crop's edges must be between 0 and 1.".into());
  }
  if !(-MAX_ANGLE..=MAX_ANGLE).contains(&crop.angle) {
    return Err(format!(
      "The crop's angle must be between -{MAX_ANGLE} and {MAX_ANGLE} degrees."
    ));
  }
  Ok(())
}

/// The width and height of what `crop` leaves of an image of a `size`, in pixels.
pub fn cropped_size(crop: &Crop, size: (u32, u32)) -> Result<(u32, u32), String> {
  Ok(Frame::new(crop, size)?.cropped_size())
}

impl Frame {
  /// Finds the frame of `crop` on an image of a width and height in pixels.
  pub fn new(crop: &Crop, (image_width, image_height): (u32, u32)) -> Result<Self, String> {
    let (sin, cos) = crop.angle.to_radians().sin_cos();
    // From one corner to the other across the photo, turned back by the angle, is the frame's size.
    let across = (crop.right - crop.left) * f64::from(image_width);
    let down = (crop.bottom - crop.top) * f64::from(image_height);
    let width = across * cos + down * sin;
    let height = down * cos - across * sin;
    if width <= 0.0 || height <= 0.0 {
      return Err(
        "The crop is empty: its bottom right corner isn't below and right of its top left.".into(),
      );
    }
    Ok(Self {
      image_width,
      image_height,
      center_x: (crop.left + crop.right) / 2.0 * f64::from(image_width),
      center_y: (crop.top + crop.bottom) / 2.0 * f64::from(image_height),
      width,
      height,
      sin,
      cos,
    })
  }

  /// The width and height of the image it cuts out, in pixels.
  pub fn cropped_size(&self) -> (u32, u32) {
    if self.is_turned() {
      let whole = |length: f64| length.round().max(1.0) as u32;
      (whole(self.width), whole(self.height))
    } else {
      (self.columns().1, self.rows().1)
    }
  }

  /// Whether the photo is straightened, and not only cropped.
  pub fn is_turned(&self) -> bool {
    self.sin != 0.0
  }

  /// The first column of the image, and the number of columns, in a frame that isn't turned.
  pub fn columns(&self) -> (u32, u32) {
    whole_pixels(self.center_x, self.width, self.image_width)
  }

  /// The first row and the number of rows.
  pub fn rows(&self) -> (u32, u32) {
    whole_pixels(self.center_y, self.height, self.image_height)
  }
}

/// Cuts `frame` out of `image` and turns it upright.
pub fn crop_and_straighten(image: &LinearImage, frame: &Frame) -> LinearImage {
  if frame.is_turned() {
    turn_upright(image, frame)
  } else {
    cut_out(image, frame)
  }
}

/// Copies a frame that isn't turned, to the nearest whole pixel.
fn cut_out(image: &LinearImage, frame: &Frame) -> LinearImage {
  let ((left, width), (top, height)) = (frame.columns(), frame.rows());
  imageops::crop_imm(image, left, top, width, height).to_image()
}

/// The first pixel and the number of pixels, at least one, that a `length` around `center` covers.
fn whole_pixels(center: f64, length: f64, image_length: u32) -> (u32, u32) {
  let start = ((center - length / 2.0).round() as u32).min(image_length - 1);
  let end = ((center + length / 2.0).round() as u32).clamp(start + 1, image_length);
  (start, end - start)
}

/// Samples a turned frame into an upright image.
fn turn_upright(image: &LinearImage, frame: &Frame) -> LinearImage {
  let (width, height) = frame.cropped_size();
  let mut upright = LinearImage::new(width, height);
  change_rows(&mut upright, |y, row| {
    let down = y as f64 + 0.5 - f64::from(height) / 2.0;
    for (x, color) in row.iter_mut().enumerate() {
      // From the middle of the result to the middle of this pixel, then the same way on the photo,
      // where the frame is turned clockwise.
      let right = x as f64 + 0.5 - f64::from(width) / 2.0;
      *color = sample(
        image,
        frame.center_x + right * frame.cos - down * frame.sin,
        frame.center_y + right * frame.sin + down * frame.cos,
      );
    }
  });
  upright
}

/// The color of `image` at a point between its pixels, from the 4 × 4 pixels around it (bicubic
/// interpolation). Reading only the nearest 2 × 2 would soften the whole photo. Past the image's
/// edge, its outermost pixels repeat.
fn sample(image: &LinearImage, x: f64, y: f64) -> [f32; 3] {
  // A pixel's color is at its middle, half a pixel in.
  let (x, y) = (x - 0.5, y - 0.5);
  let column_weights = cubic_weights((x - x.floor()) as f32);
  let row_weights = cubic_weights((y - y.floor()) as f32);
  let (first_column, first_row) = (x.floor() as i64 - 1, y.floor() as i64 - 1);
  let last_column = i64::from(image.width()) - 1;
  let last_row = i64::from(image.height()) - 1;

  let mut color = [0.0_f32; 3];
  for (row, row_weight) in (first_row..).zip(row_weights) {
    let row = row_at(image, row.clamp(0, last_row) as usize);
    for (column, column_weight) in (first_column..).zip(column_weights) {
      let weight = row_weight * column_weight;
      let pixel = row[column.clamp(0, last_column) as usize];
      for (sum, value) in color.iter_mut().zip(pixel) {
        *sum += weight * value;
      }
    }
  }
  // Beside a sharp edge the curve can overshoot, but light can't be less than none.
  color.map(|value| value.max(0.0))
}

/// How much each of four pixels in a row counts for a point `t` of the way from the second to the
/// third, by the Catmull-Rom curve, which passes through every pixel's own value.
fn cubic_weights(t: f32) -> [f32; 4] {
  let (t2, t3) = (t * t, t * t * t);
  [
    (2.0 * t2 - t - t3) / 2.0,
    (3.0 * t3 - 5.0 * t2 + 2.0) / 2.0,
    (4.0 * t2 + t - 3.0 * t3) / 2.0,
    (t3 - t2) / 2.0,
  ]
}
