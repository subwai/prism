import { hasLibraryCopyNote } from '#disk/library-copy-note';
import { LIBRARY_COPY_REASON } from '@prism/shared';

/**
 * Runs `edit`, which changes files in the library folder at `root`, unless Prism Host keeps that
 * folder only as a copy. It looks at the disk each time, as another host can become the primary at
 * any moment, before the window has heard and turned its editing off.
 */
export async function editUnlessCopy<Result>(
  root: string,
  edit: () => Promise<Result>,
): Promise<Result> {
  if (await hasLibraryCopyNote(root)) {
    throw new Error(LIBRARY_COPY_REASON);
  }
  return edit();
}
