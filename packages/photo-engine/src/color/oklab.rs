//! Oklab, a color space made to match how people see: equal steps in it look about equally large.
//! It was published by Björn Ottosson in 2020, with the numbers in the two matrices here.

use crate::srgb_curve::decode_light;
use crate::working_space::{
  to_pixel_matrix, transform_color, transform_white, working_space_to_xyz,
};
use moxcms::{Chromaticity, ColorProfile, Matrix3d, adaption_matrix_d};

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

impl Oklab {
  /// How strong the color is: 0 for grey, and about 0.3 for the strongest a screen shows.
  pub fn chroma(self) -> f32 {
    (self.a * self.a + self.b * self.b).sqrt()
  }
}

/// Converts colors between the working space and Oklab.
pub struct OklabConversion {
  light_to_cones: [[f32; 3]; 3],
  cone_roots_to_oklab: [[f32; 3]; 3],
  oklab_to_cone_roots: [[f32; 3]; 3],
  cones_to_light: [[f32; 3]; 3],
}

impl OklabConversion {
  pub fn new() -> Self {
    // Oklab takes daylight for white, and the working space the warmer light prints are viewed in.
    let to_daylight = adaption_matrix_d(Chromaticity::D50.to_xyz(), Chromaticity::D65.to_xyz());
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
  pub fn to_oklab(&self, light: [f32; 3]) -> Oklab {
    let cone_roots = transform_color(&self.light_to_cones, light).map(f32::cbrt);
    let [lightness, a, b] = transform_color(&self.cone_roots_to_oklab, cone_roots);
    Oklab { lightness, a, b }
  }

  /// The pixel of an Oklab color. What the working space can't hold turns to its nearest color, a
  /// channel at a time.
  pub fn to_light(&self, Oklab { lightness, a, b }: Oklab) -> [f32; 3] {
    let cone_roots = transform_color(&self.oklab_to_cone_roots, [lightness, a, b]);
    let cones = cone_roots.map(|root| root * root * root);
    transform_color(&self.cones_to_light, cones).map(|value| value.max(0.0))
  }

  /// The hue at an angle on Lightroom's color wheel, in degrees, as a color with a strength of 1.
  /// Red is at 0, yellow at 60, green at 120 and blue at 240, as in HSL, the simple way to describe
  /// screen colors that Lightroom's sliders use.
  pub fn wheel_hue(&self, degrees: f32) -> Oklab {
    let to_working_space = to_pixel_matrix(
      ColorProfile::new_srgb().transform_matrix(&ColorProfile::new_pro_photo_rgb()),
    );
    let light = transform_color(&to_working_space, strongest_srgb_color(degrees));
    let color = self.to_oklab(light);
    let chroma = color.chroma();
    Oklab {
      a: color.a / chroma,
      b: color.b / chroma,
      ..color
    }
  }
}

/// The strongest sRGB color of a hue in degrees, in linear light.
fn strongest_srgb_color(degrees: f32) -> [f32; 3] {
  // Each channel is at its full a third of the way around the wheel, and at 0 for another third.
  [0.0, 120.0, 240.0].map(|full_at| {
    let around = (degrees - full_at).rem_euclid(360.0);
    let away = around.min(360.0 - around);
    let stored = (2.0 - away / 60.0).clamp(0.0, 1.0);
    decode_light(f64::from(stored)) as f32
  })
}

/// Scales a matrix so that it turns white, 1 in all channels, into exactly 1 in all of them. Oklab's
/// published numbers are rounded, which would give greys a trace of color.
fn whiten(matrix: Matrix3d) -> Matrix3d {
  let white = transform_white(matrix);
  Matrix3d {
    v: std::array::from_fn(|row| matrix.v[row].map(|value| value / white[row])),
  }
}
