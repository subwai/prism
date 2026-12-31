//! A photo's settings as JavaScript hands them over. `index.d.ts` explains each of them.

use napi_derive::napi;

/// The part of a photo to keep.
#[napi(object)]
pub struct Crop {
  pub top: f64,
  pub left: f64,
  pub bottom: f64,
  pub right: f64,
  pub angle: f64,
}

/// What light a photo was taken in.
#[napi(discriminant = "kind", discriminant_case = "kebab-case")]
pub enum WhiteBalanceAdjustment {
  AsShot,
  Absolute { temperature: f64, tint: f64 },
  Relative { temperature: f64, tint: f64 },
}

/// The basic tone sliders.
#[napi(object)]
pub struct ToneAdjustment {
  pub exposure: Option<f64>,
  pub contrast: Option<f64>,
  pub highlights: Option<f64>,
  pub shadows: Option<f64>,
  pub whites: Option<f64>,
  pub blacks: Option<f64>,
}

/// The tone curve's sliders, and where the parts of the tones they move meet.
#[napi(object)]
pub struct ParametricCurve {
  pub shadows: Option<f64>,
  pub darks: Option<f64>,
  pub lights: Option<f64>,
  pub highlights: Option<f64>,
  pub shadow_split: Option<f64>,
  pub midtone_split: Option<f64>,
  pub highlight_split: Option<f64>,
}

/// A point a curve goes through: its input and its output, from 0 to 255.
pub type CurvePoint = (f64, f64);

/// The tone curves.
#[napi(object)]
pub struct CurvesAdjustment {
  pub parametric: Option<ParametricCurve>,
  pub rgb: Option<Vec<CurvePoint>>,
  pub red: Option<Vec<CurvePoint>>,
  pub green: Option<Vec<CurvePoint>>,
  pub blue: Option<Vec<CurvePoint>>,
}

/// The color settings.
#[napi(object)]
pub struct ColorAdjustment {
  pub vibrance: Option<f64>,
  pub saturation: Option<f64>,
  pub convert_to_grayscale: Option<bool>,
  pub hsl: Option<HslAdjustment>,
  pub gray_mixer: Option<GrayMixerAdjustment>,
  pub color_grading: Option<ColorGradingAdjustment>,
}

/// The color mixer's sliders for one band of hues.
#[napi(object)]
pub struct HslBandAdjustment {
  pub hue: Option<f64>,
  pub saturation: Option<f64>,
  pub luminance: Option<f64>,
}

/// The color mixer: its sliders for each band of hues.
#[napi(object)]
pub struct HslAdjustment {
  pub red: Option<HslBandAdjustment>,
  pub orange: Option<HslBandAdjustment>,
  pub yellow: Option<HslBandAdjustment>,
  pub green: Option<HslBandAdjustment>,
  pub aqua: Option<HslBandAdjustment>,
  pub blue: Option<HslBandAdjustment>,
  pub purple: Option<HslBandAdjustment>,
  pub magenta: Option<HslBandAdjustment>,
}

/// How bright each band of hues becomes in black and white.
#[napi(object)]
pub struct GrayMixerAdjustment {
  pub red: Option<f64>,
  pub orange: Option<f64>,
  pub yellow: Option<f64>,
  pub green: Option<f64>,
  pub aqua: Option<f64>,
  pub blue: Option<f64>,
  pub purple: Option<f64>,
  pub magenta: Option<f64>,
}

/// The tints of the dark, middle and bright tones.
#[napi(object)]
pub struct ColorGradingAdjustment {
  pub shadow_hue: Option<f64>,
  pub shadow_sat: Option<f64>,
  pub shadow_lum: Option<f64>,
  pub midtone_hue: Option<f64>,
  pub midtone_sat: Option<f64>,
  pub midtone_lum: Option<f64>,
  pub highlight_hue: Option<f64>,
  pub highlight_sat: Option<f64>,
  pub highlight_lum: Option<f64>,
  pub balance: Option<f64>,
  pub blending: Option<f64>,
}

/// The vignette, which darkens or brightens the corners.
#[napi(object)]
pub struct VignetteAdjustment {
  pub amount: Option<f64>,
  pub midpoint: Option<f64>,
  pub roundness: Option<f64>,
  pub feather: Option<f64>,
  pub highlights: Option<f64>,
}

/// How a shape changes the area selected so far.
#[napi(string_enum = "lowercase")]
pub enum MaskOp {
  Add,
  Subtract,
  Intersect,
}

/// One round stamp of a brush.
#[napi(object)]
pub struct BrushDab {
  pub center_x: f64,
  pub center_y: f64,
  pub radius: f64,
  pub feather: f64,
  pub flow: Option<f64>,
  pub density: Option<f64>,
}

/// One shape of a mask group, and how it combines with the shapes before it.
#[napi(discriminant = "kind", discriminant_case = "kebab-case")]
pub enum MaskShape {
  Linear {
    op: MaskOp,
    inverted: bool,
    zero_x: f64,
    zero_y: f64,
    full_x: f64,
    full_y: f64,
  },
  Radial {
    op: MaskOp,
    inverted: bool,
    top: f64,
    left: f64,
    bottom: f64,
    right: f64,
    angle: f64,
    feather: f64,
    midpoint: f64,
  },
  Brush {
    op: MaskOp,
    inverted: bool,
    dabs: Vec<BrushDab>,
  },
  LuminanceRange {
    op: MaskOp,
    inverted: bool,
    min: f64,
    max: f64,
    falloff_low: f64,
    falloff_high: f64,
  },
  ColorRange {
    op: MaskOp,
    inverted: bool,
    samples: Vec<(f64, f64, f64)>,
    amount: f64,
  },
}

/// The sliders of a mask group.
#[napi(object)]
pub struct LocalAdjustments {
  pub exposure: Option<f64>,
  pub contrast: Option<f64>,
  pub highlights: Option<f64>,
  pub shadows: Option<f64>,
  pub whites: Option<f64>,
  pub blacks: Option<f64>,
  pub temperature: Option<f64>,
  pub tint: Option<f64>,
  pub saturation: Option<f64>,
  pub clarity: Option<f64>,
  pub luminance_noise: Option<f64>,
  pub sharpness: Option<f64>,
}

/// A mask: an area built from shapes, and the sliders applied to it.
#[napi(object)]
pub struct MaskGroup {
  pub enabled: bool,
  pub inverted: bool,
  pub amount: f64,
  pub shapes: Vec<MaskShape>,
  pub adjustments: LocalAdjustments,
}
