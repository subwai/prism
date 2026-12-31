//! White balance: makes the light a photo was taken in look white.
//!
//! A light is described the way Lightroom's sliders do. Its temperature, in kelvin, is where it lies
//! on the line from candle orange to sky blue that glowing objects follow, the Planckian locus. Its
//! tint is how far it lies to the green side of that line. Telling Prism the light was bluer than
//! the camera thought makes the photo warmer, and telling it the light was greener adds magenta.

use crate::adjustments::WhiteBalanceAdjustment;
use crate::working_space::{
  luminance, to_pixel_matrix, transform_color, transform_white, working_space_to_xyz,
};
use moxcms::{Chromaticity, Matrix3d, adaption_matrix_d};

/// The temperatures Lightroom's slider goes between, in kelvin.
const TEMPERATURES: (f64, f64) = (2000.0, 50_000.0);
/// The most tint either way, in Lightroom's units.
const MAX_TINT: f64 = 150.0;
/// How many units of tint make a distance of 1 on the CIE 1960 diagram, as in Adobe's DNG SDK.
const TINT_UNITS: f64 = 3000.0;

/// The most a relative slider goes either way.
const MAX_RELATIVE: f64 = 100.0;
/// The temperature of daylight, which a JPEG's colors are made for.
const DAYLIGHT_TEMPERATURE: f64 = 6504.0;
/// How far one unit of relative temperature moves the light, in mireds: a million divided by the
/// temperature. Equal steps in mireds look equally large, which steps in kelvin don't.
const MIREDS_PER_UNIT: f64 = 1.0;

/// Where a pixel starts to count as blown out: all its channels are at least this bright.
const NEARLY_BLOWN_OUT: f32 = 0.9;

/// A color on the CIE 1960 diagram, where Lightroom measures tint.
#[derive(Clone, Copy)]
struct DiagramPoint {
  u: f64,
  v: f64,
}

/// Checks what can be checked without the photo.
pub fn check_white_balance(white_balance: &WhiteBalanceAdjustment) -> Result<(), String> {
  let (temperature, tint) = match *white_balance {
    WhiteBalanceAdjustment::AsShot => return Ok(()),
    WhiteBalanceAdjustment::Absolute { temperature, tint }
    | WhiteBalanceAdjustment::Relative { temperature, tint } => (temperature, tint),
  };
  if temperature.is_finite() && tint.is_finite() {
    Ok(())
  } else {
    Err("The white balance's temperature and tint must be numbers.".into())
  }
}

/// A change of white balance, made ready for one photo.
pub struct WhiteBalanceChange {
  /// The matrix that changes the colors.
  correction: [[f32; 3]; 3],
  /// Whether what is blown out stays white.
  spares_blown_out: bool,
}

impl WhiteBalanceChange {
  /// For a photo whose colors were made for a light of `as_shot_white`. `None` if it keeps that.
  pub fn new(white_balance: &WhiteBalanceAdjustment, as_shot_white: Chromaticity) -> Option<Self> {
    match *white_balance {
      WhiteBalanceAdjustment::AsShot => None,
      WhiteBalanceAdjustment::Absolute { temperature, tint } => {
        let light = light_from_temperature(temperature, tint);
        Some(Self {
          correction: correction_between(as_shot_white, light),
          spares_blown_out: true,
        })
      }
      WhiteBalanceAdjustment::Relative { temperature, tint } => Some(Self {
        correction: relative_correction(temperature, tint),
        spares_blown_out: false,
      }),
    }
  }

  /// Corrects the colors of a row.
  pub fn apply_to_row(&self, row: &mut [[f32; 3]]) {
    for color in row {
      *color = if self.spares_blown_out {
        correct_unless_blown_out(&self.correction, *color)
      } else {
        correct(&self.correction, *color)
      };
    }
  }
}

/// The matrix for Lightroom's relative sliders, which shift the colors a photo has.
pub fn relative_correction(temperature: f64, tint: f64) -> [[f32; 3]; 3] {
  correction_between(Chromaticity::D65, shifted_daylight(temperature, tint))
}

/// Applies the matrix of a white balance to a color.
pub fn correct(correction: &[[f32; 3]; 3], color: [f32; 3]) -> [f32; 3] {
  // The strongest colors can end up outside the working space, below 0.
  transform_color(correction, color).map(|value| value.max(0.0))
}

/// Corrects a color, but leaves one that is blown out white. The sensor was full there, so its data
/// doesn't say what color the light was, and a correction would turn a blown-out sky orange or blue.
fn correct_unless_blown_out(correction: &[[f32; 3]; 3], color: [f32; 3]) -> [f32; 3] {
  let corrected = correct(correction, color);
  let darkest = color[0].min(color[1]).min(color[2]);
  if darkest <= NEARLY_BLOWN_OUT {
    return corrected;
  }
  let blown_out = ((darkest - NEARLY_BLOWN_OUT) / (1.0 - NEARLY_BLOWN_OUT)).min(1.0);
  std::array::from_fn(|channel| {
    corrected[channel] + (color[channel] - corrected[channel]) * blown_out
  })
}

/// The matrix that changes colors made for the light `assumed` into what they are if the light was
/// `actual`. It keeps the brightness of grey.
fn correction_between(assumed: Chromaticity, actual: Chromaticity) -> [[f32; 3]; 3] {
  let to_xyz = working_space_to_xyz();
  let white = Chromaticity::D50.to_xyz();
  // The Bradford method, which scales colors as the eye's three kinds of cones do when they adapt to
  // a light: back to how the scene looked in its light, then to how it looks in white light.
  let to_scene = adaption_matrix_d(white, assumed.to_xyz());
  let to_white = adaption_matrix_d(actual.to_xyz(), white);
  let correction = to_xyz
    .inverse()
    .mat_mul(to_white)
    .mat_mul(to_scene)
    .mat_mul(to_xyz);

  let brightness = f64::from(luminance(
    transform_white(correction).map(|value| value as f32),
  ));
  to_pixel_matrix(Matrix3d {
    v: correction.v.map(|row| row.map(|value| value / brightness)),
  })
}

/// The color of a light by its temperature and tint.
fn light_from_temperature(temperature: f64, tint: f64) -> Chromaticity {
  let temperature = temperature.clamp(TEMPERATURES.0, TEMPERATURES.1);
  let (on_line, to_green) = (glow_color(temperature), direction_to_green(temperature));
  let distance = tint.clamp(-MAX_TINT, MAX_TINT) / TINT_UNITS;
  to_chromaticity(DiagramPoint {
    u: on_line.u + to_green.u * distance,
    v: on_line.v + to_green.v * distance,
  })
}

/// The color of daylight moved by Lightroom's relative sliders for photos that aren't RAW, which
/// have no temperature of their own.
fn shifted_daylight(temperature: f64, tint: f64) -> Chromaticity {
  let units = temperature.clamp(-MAX_RELATIVE, MAX_RELATIVE);
  let mireds = 1e6 / DAYLIGHT_TEMPERATURE - units * MIREDS_PER_UNIT;
  let shifted_temperature = 1e6 / mireds;

  let daylight = to_diagram(Chromaticity::D65);
  let from = glow_color(DAYLIGHT_TEMPERATURE);
  let to = glow_color(shifted_temperature);
  let to_green = direction_to_green(shifted_temperature);
  let distance = tint.clamp(-MAX_RELATIVE, MAX_RELATIVE) / TINT_UNITS;
  // Daylight lies a little beside the line of glowing objects, so it is moved along with the line
  // rather than put on it. That way, sliders at 0 change nothing.
  to_chromaticity(DiagramPoint {
    u: daylight.u + (to.u - from.u) + to_green.u * distance,
    v: daylight.v + (to.v - from.v) + to_green.v * distance,
  })
}

/// The color an object glows in at a temperature in kelvin, by Krystek's formula. It is within 0.0001
/// up to 15,000 K, and drifts to about 5 units of tint at 50,000 K, where few photos are.
fn glow_color(temperature: f64) -> DiagramPoint {
  let (t, t2) = (temperature, temperature * temperature);
  DiagramPoint {
    u: (0.860_117_757 + 1.541_182_54e-4 * t + 1.286_412_12e-7 * t2)
      / (1.0 + 8.424_202_35e-4 * t + 7.081_451_63e-7 * t2),
    v: (0.317_398_726 + 4.228_062_45e-5 * t + 4.204_816_91e-8 * t2)
      / (1.0 - 2.897_418_16e-5 * t + 1.614_560_53e-7 * t2),
  }
}

/// The direction, of length 1, that points straight away from the line of glowing objects at a
/// temperature, to its green side.
fn direction_to_green(temperature: f64) -> DiagramPoint {
  let (cooler, hotter) = (
    glow_color(temperature * 0.999),
    glow_color(temperature * 1.001),
  );
  let (along_u, along_v) = (hotter.u - cooler.u, hotter.v - cooler.v);
  let length = along_u.hypot(along_v);
  DiagramPoint {
    u: along_v / length,
    v: -along_u / length,
  }
}

fn to_chromaticity(point: DiagramPoint) -> Chromaticity {
  let divisor = 2.0 * point.u - 8.0 * point.v + 4.0;
  Chromaticity::new(
    (3.0 * point.u / divisor) as f32,
    (2.0 * point.v / divisor) as f32,
  )
}

fn to_diagram(color: Chromaticity) -> DiagramPoint {
  let (x, y) = (f64::from(color.x), f64::from(color.y));
  let divisor = -2.0 * x + 12.0 * y + 3.0;
  DiagramPoint {
    u: 4.0 * x / divisor,
    v: 6.0 * y / divisor,
  }
}
