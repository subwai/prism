//! Lightroom's masks: sliders applied to a part of the photo.
//!
//! A mask group builds an area out of shapes, and has sliders of its own for what is inside. The
//! groups are applied in order, each to what the one before made of the photo.
//!
//! All of it works a row at a time, so however many groups and shapes there are, no copy of the photo
//! is made, nor a picture of the area. Clarity, highlights and shadows also need to know the photo's
//! areas, which the guided filter keeps in a grid of limited size.

mod brush;
mod cie_lab;
mod clarity;
mod color_range;
mod linear_gradient;
mod local_change;
mod luminance_range;
mod radial_gradient;
mod selection;

use crate::LinearImage;
use crate::adjustments::MaskGroup;
use crate::image_rows::rows_mut;
use crate::slider::check_numbers;
use local_change::LocalChange;
use selection::Selection;

/// The strongest a whole group can be: twice its sliders.
const MAX_AMOUNT: f64 = 2.0;
/// This much light is added while mixing, so that black, which is endlessly many stops down, can be
/// mixed too.
const MIXING_FLOOR: f32 = 0.001;

/// Checks what can be checked without the photo.
pub fn check_masks(groups: &[MaskGroup]) -> Result<(), String> {
  for group in groups {
    check_numbers("mask", &[Some(group.amount)])?;
    local_change::check(&group.adjustments)?;
    for shape in &group.shapes {
      selection::check(shape)?;
    }
  }
  Ok(())
}

/// Applies the mask groups to `image`, which isn't cropped yet. Groups that are switched off, have no
/// shapes or an amount of 0 change nothing.
pub fn apply_masks(image: &mut LinearImage, groups: &[MaskGroup]) {
  let active = groups
    .iter()
    .filter(|group| group.enabled && group.amount > 0.0 && !group.shapes.is_empty());
  // All made ready before the first change, as a color range is described by the unchanged photo.
  let selections: Vec<(Selection, &MaskGroup)> = active
    .map(|group| (Selection::new(group, image), group))
    .collect();
  for (selection, group) in selections {
    let amount = group.amount.min(MAX_AMOUNT);
    if let Some(change) = LocalChange::new(image, &group.adjustments, amount) {
      apply_group(image, &selection, &change);
    }
  }
}

/// Applies `change` to `image` as far as `selection` has each pixel selected.
fn apply_group(image: &mut LinearImage, selection: &Selection, change: &LocalChange) {
  let width = image.width() as usize;
  let mut selected = vec![0.0; width];
  let mut shape_strengths = vec![0.0; width];
  let mut changed = vec![[0.0; 3]; width];
  for (y, row) in rows_mut(image).enumerate() {
    selection.fill_row(y, row, &mut selected, &mut shape_strengths);
    if selected.iter().all(|strength| *strength == 0.0) {
      continue;
    }
    changed.copy_from_slice(row);
    change.apply_to_row(y, &mut changed);
    for ((color, changed), strength) in row.iter_mut().zip(&changed).zip(&selected) {
      *color = mix_in_stops(*color, *changed, *strength);
    }
  }
}

/// Mixes two colors, in stops rather than in light: halfway into a gradient of 2 stops, a pixel is 1
/// stop brighter. Mixing light would make it 1.3 stops, and the gradient would look lopsided.
fn mix_in_stops(from: [f32; 3], to: [f32; 3], amount: f32) -> [f32; 3] {
  if amount <= 0.0 {
    return from;
  }
  if amount >= 1.0 {
    return to;
  }
  std::array::from_fn(|channel| {
    let (from, to) = (from[channel] + MIXING_FLOOR, to[channel] + MIXING_FLOOR);
    (from * (to / from).powf(amount) - MIXING_FLOOR).max(0.0)
  })
}
