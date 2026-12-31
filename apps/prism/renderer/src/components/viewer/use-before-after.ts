import { showsLightroomEdits } from '#data/media/previews';
import type { PhotoEntry } from '@prism/shared';
import { useState } from 'react';

/**
 * Turns the Lightroom edits of the photo `shown` off and on, to compare it before and after.
 *
 * Moving on to another photo turns them on again, so every photo opens with its edits. `leaving` is
 * the photo that stays on screen until the next has loaded: it keeps its look until it is gone, so
 * it doesn't change on its way out.
 */
export function useBeforeAfter(shown: PhotoEntry | null, leaving: PhotoEntry | null) {
  const [uneditedId, setUneditedId] = useState<string | null>(null);
  if (uneditedId !== null && uneditedId !== shown?.id && uneditedId !== leaving?.id) {
    setUneditedId(null);
  }
  const isUnedited = (entry: PhotoEntry) => entry.id === uneditedId && showsLightroomEdits(entry);
  const hasEdits = shown !== null && showsLightroomEdits(shown);
  return {
    /** Whether `shown` has edits to turn off. */
    beforeAfter: hasEdits ? ('available' as const) : ('unavailable' as const),
    /** Whether `entry` is to be shown as it was before its edits. */
    isUnedited,
    toggleBeforeAfter: () => {
      if (hasEdits) {
        setUneditedId(isUnedited(shown) ? null : shown.id);
      }
    },
  };
}
