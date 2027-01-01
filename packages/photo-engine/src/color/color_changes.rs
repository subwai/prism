//! The changes the color tools are made of: how strong a color is, and how bright.

use super::oklab::Oklab;

/// The strength, as Oklab measures it, of about the strongest colors a camera records, well beyond
/// what a screen shows. Colors this strong aren't made stronger, and those near it only a little, so
/// they keep their detail.
pub const STRONGEST_CHROMA: f32 = 0.5;

/// The part of its lightness a color loses at -1. That takes four stops of light.
pub const MOST_DARKENING: f32 = 0.6;
/// How far a dark color's lightness rises at 1, compared with itself. Brighter ones rise less, and
/// white not at all. Not over 1, so a darker color never overtakes a lighter one.
pub const MOST_BRIGHTENING: f32 = 1.0;

/// Makes a color stronger or paler by `amount`: -1 turns it grey, and 1 doubles the strength of a pale
/// color.
pub fn change_strength(color: Oklab, amount: f32) -> Oklab {
  let gain = if amount <= 0.0 {
    1.0 + amount
  } else {
    let strength = (color.chroma() / STRONGEST_CHROMA).min(1.0);
    (1.0 + amount) / (1.0 + amount * strength)
  };
  Oklab {
    a: color.a * gain,
    b: color.b * gain,
    ..color
  }
}

/// Makes a color brighter or darker by `amount`, from -1 to 1, as if more or less light fell on it.
pub fn change_brightness(color: Oklab, amount: f32) -> Oklab {
  let gain = if amount <= 0.0 {
    1.0 + amount * MOST_DARKENING
  } else {
    1.0 + amount * MOST_BRIGHTENING * (1.0 - color.lightness).max(0.0)
  };
  Oklab {
    lightness: color.lightness * gain,
    a: color.a * gain,
    b: color.b * gain,
  }
}
