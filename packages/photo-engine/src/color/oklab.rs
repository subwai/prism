//! Oklab, a color space made to match how people see: equal steps in it look about equally large.
//! It was published by Björn Ottosson in 2020, with the numbers in the two matrices here.

use crate::fast_math::fast_cbrt;
use crate::image_rows::PIXELS_AT_ONCE;
use crate::working_space::{to_pixel_matrix, transform_color, whiten, working_space_to_xyz};
use moxcms::{Chromaticity, Matrix3d, adaption_matrix_d};

/// From CIE XYZ in daylight to how much each of the eye's three kinds of cones is stimulated.
const XYZ_TO_CONES: Matrix3d = Matrix3d {
  v: [
    [0.818_933_010_1, 0.361_866_742_4, -0.128_859_713_7],
    [0.032_984_543_6, 0.929_311_871_5, 0.036_145_638_7],
    [0.048_200_301_8, 0.264_366_269_1, 0.633_851_707_0],
  ],
};
/// From the cube roots of those to lightness, `a` and `b`.
const CONE_ROOTS_TO_OKLAB: Matrix3d = Matrix3d {
  v: [
    [0.210_454_255_3, 0.793_617_785_0, -0.004_072_046_8],
    [1.977_998_495_1, -2.428_592_205_0, 0.450_593_709_9],
    [0.025_904_037_1, 0.782_771_766_2, -0.808_675_766_0],
  ],
};

/// The least and the most of a channel in the colors of the wheel, as ProPhoto RGB stores them.
const PALE_CHANNEL: (f32, f32) = (0.4, 0.6);
/// The power that turns a stored ProPhoto RGB value into light.
const PRO_PHOTO_GAMMA: f32 = 1.8;

/// A color by how it looks. `a` and `b` place it on a wheel around grey: the direction is its hue,
/// and the distance its strength.
#[derive(Clone, Copy)]
pub struct Oklab {
  /// From 0 for black to 1 for white.
  pub lightness: f32,
  /// From green, below 0, to red.
  pub a: f32,
  /// From blue, below 0, to yellow.
  pub b: f32,
}

const BLACK: Oklab = Oklab {
  lightness: 0.0,
  a: 0.0,
  b: 0.0,
};

impl Oklab {
  /// How strong the color is: 0 for grey, and about 0.3 for the strongest a screen shows.
  pub fn chroma(self) -> f32 {
    (self.a * self.a + self.b * self.b).sqrt()
  }
}

/// Converts colors between the working space and Oklab.
pub struct OklabConversion {
  pub light_to_cones: [[f32; 3]; 3],
  pub cone_roots_to_oklab: [[f32; 3]; 3],
  pub oklab_to_cone_roots: [[f32; 3]; 3],
  pub cones_to_light: [[f32; 3]; 3],
}

impl OklabConversion {
  pub fn new() -> Self {
    // Oklab takes daylight for white, and the working space the warmer light prints are viewed in.
    let to_daylight = adaption_matrix_d(Chromaticity::D50.to_xyz(), Chromaticity::D65.to_xyz());
    // The published numbers are rounded, which would give greys a trace of color.
    let light_to_cones = whiten(
      XYZ_TO_CONES
        .mat_mul(to_daylight)
        .mat_mul(working_space_to_xyz()),
    );
    Self {
      light_to_cones: to_pixel_matrix(light_to_cones),
      cone_roots_to_oklab: to_pixel_matrix(CONE_ROOTS_TO_OKLAB),
      oklab_to_cone_roots: to_pixel_matrix(CONE_ROOTS_TO_OKLAB.inverse()),
      cones_to_light: to_pixel_matrix(light_to_cones.inverse()),
    }
  }

  /// The Oklab color of a pixel.
  // Always inlined, as only then does a loop over many colors work on several at once. That makes a
  // full-size render with many edits a sixth faster.
  #[inline(always)]
  pub fn to_oklab(&self, light: [f32; 3]) -> Oklab {
    let cone_roots = transform_color(&self.light_to_cones, light).map(fast_cbrt);
    let [lightness, a, b] = transform_color(&self.cone_roots_to_oklab, cone_roots);
    Oklab { lightness, a, b }
  }

  /// The pixel of an Oklab color. What the working space can't hold turns to its nearest color, a
  /// channel at a time.
  #[inline(always)]
  pub fn to_light(&self, Oklab { lightness, a, b }: Oklab) -> [f32; 3] {
    let cone_roots = transform_color(&self.oklab_to_cone_roots, [lightness, a, b]);
    let cones = cone_roots.map(|root| root * root * root);
    transform_color(&self.cones_to_light, cones).map(|value| value.max(0.0))
  }

  /// Changes the colors of a row in Oklab. `change` gets a part of the row at a time, both as Oklab,
  /// to change, and as the light it was.
  pub fn change_row(&self, row: &mut [[f32; 3]], change: impl Fn(&mut [Oklab], &[[f32; 3]])) {
    let mut colors = [BLACK; PIXELS_AT_ONCE];
    for pixels in row.chunks_mut(PIXELS_AT_ONCE) {
      let colors = &mut colors[..pixels.len()];
      for (color, pixel) in colors.iter_mut().zip(&*pixels) {
        *color = self.to_oklab(*pixel);
      }
      change(colors, pixels);
      for (pixel, color) in pixels.iter_mut().zip(&*colors) {
        *pixel = self.to_light(*color);
      }
    }
  }

  /// The hue at an angle on Lightroom's color wheel, in degrees, as a color with a strength of 1.
  /// Red is at 0, yellow at 60, green at 120 and blue at 240, as in HSL, a simple way to describe
  /// colors by mixing three of them. Lightroom mixes those of ProPhoto RGB, not of a screen.
  pub fn wheel_hue(&self, degrees: f32) -> Oklab {
    let color = self.to_oklab(pale_wheel_color(degrees));
    let chroma = color.chroma();
    Oklab {
      a: color.a / chroma,
      b: color.b / chroma,
      ..color
    }
  }
}

/// A pale color of a hue in degrees, as light. Pale, as the wheel is for tints, and the strongest blue
/// of ProPhoto RGB is beyond what anyone can see.
fn pale_wheel_color(degrees: f32) -> [f32; 3] {
  // Each channel is at its most a third of the way around the wheel, and at its least for another
  // third.
  [0.0, 120.0, 240.0].map(|most_at| {
    let around = (degrees - most_at).rem_euclid(360.0);
    let away = around.min(360.0 - around);
    let part = (2.0 - away / 60.0).clamp(0.0, 1.0);
    let stored = PALE_CHANNEL.0 + (PALE_CHANNEL.1 - PALE_CHANNEL.0) * part;
    stored.powf(PRO_PHOTO_GAMMA)
  })
}
