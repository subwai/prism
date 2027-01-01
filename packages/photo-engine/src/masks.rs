//! Lightroom's masks: sliders applied to a part of the photo.
//!
//! A mask group builds an area out of shapes, and has sliders of its own for what is inside. The
//! groups are applied in order, each to what the one before made of the photo.
//!
//! All of it works a row at a time, so however many groups and shapes there are, no copy of the photo
//! is made, nor a picture of the area. Clarity, highlights and shadows also need to know the photo's
//! areas, which the guided filter keeps in a grid of limited size.

pub mod brush;
pub mod cie_lab;
pub mod clarity;
pub mod color_range;
pub mod linear_gradient;
pub mod local_change;
pub mod luminance_range;
pub mod radial_gradient;
pub mod selection;

use crate::LinearImage;
use crate::adjustments::MaskGroup;
use crate::brightness_stops::StopsRoom;
use crate::fast_math::{fast_exp2, fast_log2};
use crate::image_rows::change_rows_with_room;
use crate::slider::check_numbers;
use color_range::ColorExtent;
use local_change::LocalChange;
use selection::{Area, Selection};
use std::ops::Range;

/// The strongest a whole group can be: twice its sliders.
const MAX_AMOUNT: f64 = 2.0;
/// This much light is added while mixing, so that black, which is endlessly many stops down, can be
/// mixed too.
pub const MIXING_FLOOR: f32 = 0.001;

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

/// A mask group, made ready for photos of one size.
pub struct MaskChange<'a> {
  pub selection: Selection<'a>,
  pub change: LocalChange,
}

impl<'a> MaskChange<'a> {
  /// For a photo of a width and height in pixels, which isn't cropped yet. `None` if the group is
  /// switched off, or has no shapes, an amount of 0 or all its sliders at 0.
  pub fn new(group: &'a MaskGroup, size: (u32, u32)) -> Option<Self> {
    if !group.enabled || group.amount <= 0.0 || group.shapes.is_empty() {
      return None;
    }
    Some(Self {
      change: LocalChange::new(&group.adjustments, group.amount.min(MAX_AMOUNT))?,
      selection: Selection::new(group, size),
    })
  }
}

/// Room to mask a row in, kept from row to row so that they needn't allocate it.
struct MaskRoom {
  /// How strongly each pixel is selected.
  selected: Vec<f32>,
  /// How strongly one shape selects it.
  shape_strengths: Vec<f32>,
  /// The row as the sliders change it, before it is mixed with the row as it was.
  changed: Vec<[f32; 3]>,
  stops: StopsRoom,
}

impl MaskRoom {
  /// For rows of `width` pixels.
  fn new(width: usize) -> Self {
    Self {
      selected: vec![0.0; width],
      shape_strengths: vec![0.0; width],
      changed: vec![[0.0; 3]; width],
      stops: StopsRoom::new(width),
    }
  }
}

/// Applies the mask groups to `image`, one after the other.
pub fn apply_masks(image: &mut LinearImage, masks: &[MaskChange]) {
  // Measured before the first change, as a color range is described by the unchanged photo. Left
  // empty when no shape is one, as measuring takes a while.
  let extent = if needs_color_extent(masks) {
    ColorExtent::measure(image)
  } else {
    ColorExtent::default()
  };
  for mask in masks {
    apply_group(image, mask, &extent);
  }
}

/// Whether a shape goes by the photo's colors, and so needs their extent.
pub fn needs_color_extent(masks: &[MaskChange]) -> bool {
  masks
    .iter()
    .flat_map(|mask| &mask.selection.shapes)
    .any(|shape| matches!(shape.area, Area::Color(_)))
}

/// Applies the sliders of a group to `image` as far as each pixel is selected.
fn apply_group(
  image: &mut LinearImage,
  MaskChange { selection, change }: &MaskChange,
  extent: &ColorExtent,
) {
  let areas = change.find_areas(image);
  let width = image.width() as usize;
  change_rows_with_room(
    image,
    || MaskRoom::new(width),
    |room, y, row| {
      let selected = &mut room.selected;
      selection.fill_row(y, row, extent, selected, &mut room.shape_strengths);
      let Some(part) = selected_part(selected) else {
        return;
      };
      let (row, changed) = (&mut row[part.clone()], &mut room.changed[part.clone()]);
      changed.copy_from_slice(row);
      change.apply_to_row((part.start, y), changed, &areas, &mut room.stops);
      mix_in_stops(row, changed, &selected[part]);
    },
  );
}

/// From the first to the last pixel of a row that is selected at all. `None` if none is.
fn selected_part(selected: &[f32]) -> Option<Range<usize>> {
  let is_selected = |strength: &f32| *strength > 0.0;
  let first = selected.iter().position(is_selected)?;
  let last = selected.iter().rposition(is_selected)?;
  Some(first..last + 1)
}

/// Mixes the colors of `row` with `changed` by `amounts`, from 0 to 1. It does so in stops rather than
/// in light: halfway into a gradient of 2 stops, a pixel is 1 stop brighter. Mixing light would make it
/// 1.3 stops, and the gradient would look lopsided. What `changed` holds is overwritten.
///
/// It goes over the row three times, as the compiler makes loops this simple work on several pixels at
/// once. A single loop with all of it takes three times as long.
fn mix_in_stops(row: &mut [[f32; 3]], changed: &mut [[f32; 3]], amounts: &[f32]) {
  for (value, light) in changed
    .as_flattened_mut()
    .iter_mut()
    .zip(row.as_flattened())
  {
    *value = fast_log2((*value + MIXING_FLOOR) / (*light + MIXING_FLOOR));
  }
  // It now holds how many stops brighter each channel would be.
  let stops_to_add = changed;
  for (stops, amount) in stops_to_add.iter_mut().zip(amounts) {
    *stops = stops.map(|channel| channel * amount);
  }
  for (light, stops) in row
    .as_flattened_mut()
    .iter_mut()
    .zip(stops_to_add.as_flattened())
  {
    *light = ((*light + MIXING_FLOOR) * fast_exp2(*stops) - MIXING_FLOOR).max(0.0);
  }
}
