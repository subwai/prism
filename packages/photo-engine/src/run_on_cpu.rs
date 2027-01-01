//! Runs a photo's prepared edits on the processor.

use crate::LinearImage;
use crate::brightness_stops::{StopsRoom, measure_areas};
use crate::crop::crop_and_straighten;
use crate::image_rows::{change_rows, change_rows_with_room};
use crate::masks::apply_masks;
use crate::prepared_pipeline::PreparedPipeline;
use crate::resize::shrink_to;
use crate::scene_light::restore_scene_light;

/// Shrinks `photo` to the size it is edited at, edits it, and crops and shrinks it.
pub fn run_on_cpu(photo: LinearImage, edits: &PreparedPipeline) -> Result<LinearImage, String> {
  let mut photo = shrink_to(photo, edits.photo_size)?;
  change_whole_photo(&mut photo, edits);
  apply_masks(&mut photo, &edits.masks);
  if let Some(frame) = &edits.frame {
    photo = crop_and_straighten(&photo, frame);
  }
  let mut finished = shrink_to(photo, edits.finished_size)?;
  if edits.vignette.is_some() || edits.color_grading.is_some() {
    change_rows(&mut finished, |y, row| {
      if let Some(vignette) = &edits.vignette {
        vignette.apply_to_row(y, row);
      }
      if let Some(color_grading) = &edits.color_grading {
        color_grading.apply_to_row(row);
      }
    });
  }
  Ok(finished)
}

/// Applies the edits that aren't for a part of the photo: white balance, tone, curves and color.
fn change_whole_photo(photo: &mut LinearImage, edits: &PreparedPipeline) {
  if edits.restores_scene_light || edits.white_balance.is_some() {
    change_rows(photo, |_, row| {
      if edits.restores_scene_light {
        restore_scene_light(row);
      }
      if let Some(white_balance) = &edits.white_balance {
        white_balance.apply_to_row(row);
      }
    });
  }
  if edits.tone.is_none() && edits.curves.is_none() && edits.color.is_none() {
    return;
  }
  let areas = edits
    .tone
    .as_ref()
    .filter(|tone| tone.uses_areas())
    .map(|tone| tone.find_areas(&measure_areas(photo)));
  let width = photo.width() as usize;
  // Together, as reading a large photo from memory for each of them would take longer.
  change_rows_with_room(
    photo,
    || StopsRoom::new(width),
    |room, y, row| {
      if let Some(tone) = &edits.tone {
        tone.apply_to_row((0, y), row, areas.as_ref(), room);
      }
      if let Some(curves) = &edits.curves {
        curves.apply_to_row(row);
      }
      if let Some(color) = &edits.color {
        color.apply_to_row(row);
      }
    },
  );
}
