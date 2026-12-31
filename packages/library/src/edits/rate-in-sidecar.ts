import { parsedSidecarOf } from '#adjustments/parsed-sidecar';
import { besideFile } from '#disk/move-with-sidecar';
import type { ListedSidecar } from '#disk/sidecar-file';
import { type SidecarRewrite, writeRatingIntoSidecar } from '#disk/sidecar-rating';
import { sidecarMetadataOf } from '#indexer/pair-sidecars';
import type { PhotoLibrary } from '#library/library';
import { findSidecar } from '#sidecars/find-sidecar';
import { newSidecarName } from '#sidecars/new-sidecar-name';
import { joinEntryId, parentIdOf, type Rating } from '@prism/shared';

/** What rating a photo in its sidecar did. */
export interface RatedSidecar extends Pick<SidecarRewrite, 'after' | 'before'> {
  /** The sidecar's path in the library, spelled as an entry's ID is. */
  id: string;
}

/**
 * Rates the photo `entryId` in its `.xmp` sidecar, making one if it has none, and leaves the photo's
 * own file alone. Returns `null` if there was no sidecar and no rating to keep in one.
 */
export async function rateInSidecar(
  library: PhotoLibrary,
  entryId: string,
  stars: Rating | null,
): Promise<RatedSidecar | null> {
  const known = await findSidecar(library, entryId);
  const name = known?.name ?? (await newSidecarName(library, entryId));
  const id = joinEntryId(parentIdOf(entryId), name);
  // The watcher's report of the sidecar waits until the catalog has it as written, so the change is
  // neither read again nor taken for another app's.
  return library.rewrite(id, async () => {
    const file = besideFile(await library.resolve(entryId), name);
    const rewrite = await writeRatingIntoSidecar({ file, stars, writer: library.writer });
    if (!rewrite) {
      return null;
    }
    const { after, before, xmpText } = rewrite;
    await storeSidecar(library, { photoId: entryId, sidecar: after, xmpText });
    return { after, before, id };
  });
}

/** Stores the photo's `sidecar` as just written, holding `xmpText`, so it isn't read again. */
function storeSidecar(
  { catalog }: PhotoLibrary,
  written: { photoId: string; sidecar: ListedSidecar; xmpText: string },
): Promise<void> {
  const listed = sidecarMetadataOf(written.photoId, written.sidecar);
  catalog.write({ kind: 'upsertSidecars', sidecars: [listed] });
  catalog.write({
    adjustments: [parsedSidecarOf(listed, written.xmpText)],
    kind: 'storeAdjustments',
  });
  return catalog.committed();
}
