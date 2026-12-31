//! Runs a photo's prepared edits on the processor.

use crate::LinearImage;
use crate::brightness_stops::{StopsRoom, measure_areas};
use crate::crop::crop_and_straighten;
use crate::image_rows::{change_rows, change_rows_with_room};
use crate::masks::apply_masks;
use crate::prepared_pipeline::PreparedPipeline;
use crate::resize::shrink_to;

/// Edits `photo`, which has the size `edits` were prepared for, and crops and shrinks it.
pub fn run_on_cpu(mut photo: LinearImage, edits: &PreparedPipeline) -> Result<LinearImage, String> {
  change_whole_photo(&mut photo, edits);
  apply_masks(&mut photo, &edits.masks);
  if let Some(frame) = &edits.frame {
    photo = crop_and_straighten(&photo, frame);
  }
  let mut finished = shrink_to(photo, edits.finished_size)?;
  if let Some(vignette) = &edits.vignette {
    change_rows(&mut finished, |y, row| vignette.apply_to_row(y, row));
  }
  Ok(finished)
}

/// Applies the edits that aren't for a part of the photo: white balance, tone, curves and color.
fn change_whole_photo(photo: &mut LinearImage, edits: &PreparedPipeline) {
  if let Some(white_balance) = &edits.white_balance {
    change_rows(photo, |_, row| white_balance.apply_to_row(row));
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
