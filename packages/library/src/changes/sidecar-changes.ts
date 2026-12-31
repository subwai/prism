import type { AdjustmentsReader } from '#adjustments/adjustments-reader';
import type { PathChange } from '#changes/describe-changes';
import type { Share } from '#disk/share/share';
import { listMatchingSidecarsInFolder } from '#disk/sidecar-file';
import {
  diffSidecars,
  isPairablePhoto,
  isSidecarName,
  type PairableEntry,
  pairSidecars,
  sidecarTargetOf,
  stemOf,
} from '#indexer/pair-sidecars';
import type { Catalog, SidecarMetadata } from '@prism/catalog';
import { type FolderChange, isInsideAny, nameOf } from '@prism/shared';

const NO_REMOVED_ENTRIES: ReadonlySet<string> = new Set();

/** Splits watcher path changes into regular gallery paths and `.xmp` sidecar paths. */
export function splitSidecarChanges(changes: readonly PathChange[]): {
  regular: PathChange[];
  sidecars: PathChange[];
} {
  const regular: PathChange[] = [];
  const sidecars: PathChange[] = [];
  for (const change of changes) {
    if (change.id !== '.' && isSidecarName(nameOf(change.id))) {
      sidecars.push(change);
    } else {
      regular.push(change);
    }
  }
  return { regular, sidecars };
}

/** Merges sidecar-driven photo invalidations into regular `FolderChange`s without duplicates. */
export function mergeSidecarChanges(
  regular: readonly FolderChange[],
  sidecarDriven: readonly FolderChange[],
): FolderChange[] {
  if (sidecarDriven.length === 0) {
    return [...regular];
  }
  const merged = [...regular];
  const indexById = new Map(merged.map((change, index) => [change.id, index]));
  for (const change of sidecarDriven) {
    const existingIndex = indexById.get(change.id);
    if (existingIndex === undefined) {
      indexById.set(change.id, merged.length);
      merged.push(change);
    } else {
      const existing = merged[existingIndex];
      if (existing?.entry) {
        merged[existingIndex] = { ...existing, contentChanged: true };
      }
    }
  }
  return merged;
}

export interface SidecarChangeSources {
  adjustments: AdjustmentsReader;
  catalog: Catalog;
  root: string;
  share: Share;
}

/**
 * Resyncs companion `.xmp` sidecars for the folders named in `sidecarChanges`:
 * - Looks up only the affected stems' `.xmp` files on disk (never stat'ing unrelated photos).
 * - Updates `entry_adjustments` via `upsertSidecars` / `clearSidecars` and wakes the background
 *   adjustments reader.
 * - Returns `FolderChange` entries (`contentChanged: true`) for each paired photo whose sidecar
 *   was added, modified, or removed so listeners invalidate thumbnails and views.
 */
export async function applySidecarChanges(
  sources: SidecarChangeSources,
  sidecarChanges: readonly PathChange[],
  removedFolders: Set<string>,
): Promise<FolderChange[]> {
  const byFolder = groupSidecarNamesByFolder(sidecarChanges, removedFolders);
  if (byFolder.size === 0) {
    return [];
  }
  const changed: FolderChange[] = [];
  for (const [folderId, sidecarNames] of byFolder) {
    const folderChanges = await syncAffectedSidecarsInFolder(sources, folderId, sidecarNames);
    changed.push(...folderChanges);
  }
  return changed;
}

function groupSidecarNamesByFolder(
  changes: readonly PathChange[],
  removedFolders: Set<string>,
): Map<string, string[]> {
  const byFolder = new Map<string, string[]>();
  for (const { id, parentId } of changes) {
    if (isInsideAny(removedFolders, id)) {
      continue;
    }
    const name = nameOf(id);
    const list = byFolder.get(parentId);
    if (list) {
      list.push(name);
    } else {
      byFolder.set(parentId, [name]);
    }
  }
  return byFolder;
}

async function syncAffectedSidecarsInFolder(
  { adjustments, catalog, root, share }: SidecarChangeSources,
  folderId: string,
  changedNames: readonly string[],
): Promise<FolderChange[]> {
  const before = await catalog.call('folderBeforeRead', folderId);
  const { affectedPhotos, beforeAffected, wantedTargets } = affectedPhotosFor(
    before.entries,
    before.sidecars,
    changedNames,
  );
  if (affectedPhotos.length === 0) {
    return [];
  }

  const onDisk = await listMatchingSidecarsInFolder(
    root,
    folderId,
    (name) => isSidecarName(name) && wantedTargets.has(sidecarTargetOf(name)),
  );
  if (onDisk === null) {
    // Folder disappeared or volume went offline; never clear sidecars while offline.
    await share.isVolumeThere();
    return [];
  }

  const paired = pairSidecars(affectedPhotos, onDisk);
  const { cleared, upserts } = diffSidecars(beforeAffected, paired, NO_REMOVED_ENTRIES);
  if (cleared.length > 0 && !(await share.isVolumeThere())) {
    return [];
  }
  if (upserts.length > 0) {
    catalog.write({ kind: 'upsertSidecars', sidecars: upserts });
    adjustments.wake();
  }
  if (cleared.length > 0) {
    catalog.write({ ids: cleared, kind: 'clearSidecars' });
  }
  const affectedIds = [...upserts.map((sidecar) => sidecar.id), ...cleared];
  if (affectedIds.length === 0) {
    return [];
  }
  // Ensure writes are committed before reading back updated entries for listeners.
  await catalog.committed();
  const entries = await Promise.all(affectedIds.map((id) => catalog.call('entryAt', id)));
  return affectedIds.flatMap((id, index): FolderChange[] => {
    const entry = entries[index];
    return entry
      ? [{ contentChanged: true, entry, folderContentsChanged: false, id, parentId: folderId }]
      : [];
  });
}

function affectedPhotosFor(
  entries: readonly { id: string; kind: PairableEntry['kind'] }[],
  beforeSidecars: readonly SidecarMetadata[],
  changedNames: readonly string[],
) {
  const affectedStems = new Set<string>();
  const changedSidecarLower = new Set<string>();
  for (const name of changedNames) {
    changedSidecarLower.add(name.toLowerCase());
    const target = sidecarTargetOf(name);
    if (target.length > 0) {
      affectedStems.add(target);
      affectedStems.add(stemOf(target));
    }
  }
  const previouslyPairedIds = new Set(
    beforeSidecars
      .filter((sidecar) => changedSidecarLower.has(sidecar.sidecarName.toLowerCase()))
      .map((sidecar) => sidecar.id),
  );
  const affectedPhotos: PairableEntry[] = [];
  for (const entry of entries) {
    const name = nameOf(entry.id);
    if (
      isPairablePhoto({ kind: entry.kind, name }) &&
      (affectedStems.has(stemOf(name).toLowerCase()) || previouslyPairedIds.has(entry.id))
    ) {
      affectedPhotos.push({ id: entry.id, kind: entry.kind, name });
    }
  }
  const affectedIds = new Set(affectedPhotos.map((photo) => photo.id));
  const beforeAffected = beforeSidecars.filter((sidecar) => affectedIds.has(sidecar.id));
  const wantedTargets = new Set<string>();
  for (const photo of affectedPhotos) {
    wantedTargets.add(photo.name.toLowerCase());
    wantedTargets.add(stemOf(photo.name).toLowerCase());
  }
  return { affectedPhotos, beforeAffected, wantedTargets };
}
