import { pairSidecars, stemOf } from '#indexer/pair-sidecars';
import type { PhotoLibrary } from '#library/library';
import { photoAndSiblings } from '#sidecars/find-sidecar';
import { nameOf } from '@prism/shared';

/**
 * The name for a new sidecar of the photo `entryId`: `a.xmp` for `a.CR3`, as Lightroom names it. If
 * that would be the sidecar of another photo, such as an `a.ARW` beside it, it is `a.CR3.xmp`.
 */
export async function newSidecarName(library: PhotoLibrary, entryId: string): Promise<string> {
  const photoName = nameOf(entryId);
  const name = `${stemOf(photoName)}.xmp`;
  const [pair] = pairSidecars(await photoAndSiblings(library, entryId), [
    { inode: null, modifiedMs: 0, name, size: 0 },
  ]);
  return pair?.id === entryId ? name : `${photoName}.xmp`;
}
