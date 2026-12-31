import { findSidecarsNamed, type ListedSidecar } from '#disk/sidecar-file';
import { isPairablePhoto, type PairableEntry, pairSidecars, stemOf } from '#indexer/pair-sidecars';
import type { PhotoLibrary } from '#library/library';
import { mediaKind } from '@prism/media';
import { nameOf, parentIdOf } from '@prism/shared';

/** The sidecar the catalog has paired with the photo `entryId`, or `null` if it has none. */
export async function recordedSidecar(
  library: PhotoLibrary,
  entryId: string,
): Promise<ListedSidecar | null> {
  const row = await library.catalog.call('entryAdjustmentsAt', entryId);
  if (
    row?.source !== 'sidecar' ||
    row.sidecarName === null ||
    row.sidecarSize === null ||
    row.sidecarModifiedMs === null
  ) {
    return null;
  }
  return {
    inode: row.sidecarInode,
    modifiedMs: row.sidecarModifiedMs,
    name: row.sidecarName,
    size: row.sidecarSize,
  };
}

function pairableOf(entryId: string): PairableEntry {
  const name = nameOf(entryId);
  return { id: entryId, kind: mediaKind(name) ?? 'file', name };
}

/** The photo `entryId` and what the catalog has beside it, which sidecars there are paired among. */
export async function photoAndSiblings(
  library: PhotoLibrary,
  entryId: string,
): Promise<PairableEntry[]> {
  const { entries } = await library.catalog.call('folderBeforeRead', parentIdOf(entryId));
  const siblings = entries
    .filter(({ id }) => id !== entryId)
    .map(({ id, kind }) => ({ id, kind, name: nameOf(id) }));
  return [pairableOf(entryId), ...siblings];
}

/**
 * The sidecar of the photo `entryId`, or `null` if it has none. If the catalog has none, it looks on
 * the disk too, as the sidecar may be so new that the catalog hasn't heard of it.
 */
export async function findSidecar(
  library: PhotoLibrary,
  entryId: string,
): Promise<ListedSidecar | null> {
  const recorded = await recordedSidecar(library, entryId);
  if (recorded) {
    return recorded;
  }
  if (!isPairablePhoto(pairableOf(entryId))) {
    return null;
  }
  const name = nameOf(entryId);
  const found = await findSidecarsNamed(library.root, parentIdOf(entryId), [
    `${name}.xmp`,
    `${stemOf(name)}.xmp`,
  ]);
  if (found.length === 0) {
    return null;
  }
  // `a.xmp` beside `a.CR3` and `a.JPG` belongs to only one of them, so the photo is paired among
  // the others in its folder.
  const photos = await photoAndSiblings(library, entryId);
  const pair = pairSidecars(photos, found).find(({ id }) => id === entryId);
  return found.find((sidecar) => sidecar.name === pair?.sidecarName) ?? null;
}
