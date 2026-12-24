import { rememberedFile } from '#photos/main/remembered/remembered-file';
import { isViewSpec } from '#photos/validate';
import { FRAME_TV_INTERVALS, type ViewSpec } from '@prism/shared';
import {
  array,
  custom,
  type InferOutput,
  nullable,
  object,
  picklist,
  safeParse,
  string,
} from 'valibot';

/** A TV that allowed Prism. */
const ALLOWED_TV = object({
  address: string(),
  name: string(),
  /** What the TV gave Prism when its owner allowed it, to connect with. */
  token: string(),
});

/** What to show on the TV. */
const SHOW = object({
  folderName: string(),
  intervalMinutes: picklist(FRAME_TV_INTERVALS),
  /** Which library the photos are in; see `sessionStorageKey`. */
  libraryKey: string(),
  spec: custom<ViewSpec>(isViewSpec),
});

const SAVED_SLIDESHOW = object({
  /** What is being shown, or `null` when stopped. */
  show: nullable(SHOW),
  /** The TV used last, or `null` before the first. */
  tv: nullable(ALLOWED_TV),
  /** The pictures Prism put on that TV, by the TV's own IDs, to delete once others replace them. */
  uploadedIds: array(string()),
});

export type AllowedTV = InferOutput<typeof ALLOWED_TV>;
export type Show = InferOutput<typeof SHOW>;
/** The TV slideshow as it is kept between launches, so it goes on after a restart. */
export type SavedSlideshow = InferOutput<typeof SAVED_SLIDESHOW>;

export const NO_SLIDESHOW: SavedSlideshow = { show: null, tv: null, uploadedIds: [] };

export const savedSlideshowFile = rememberedFile<SavedSlideshow>('frame-tv.json', (value) => {
  const result = safeParse(SAVED_SLIDESHOW, value);
  return result.success ? result.output : undefined;
});
