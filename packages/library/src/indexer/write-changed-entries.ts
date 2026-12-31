import type { FolderReadPart } from '#disk/read-folder';
import type { ListedSidecar } from '#disk/sidecar-file';
import { isPairablePhoto, isSidecarName, type PairableEntry } from '#indexer/pair-sidecars';
import type { CatalogEntry, CatalogWrite, FolderTimes } from '@prism/catalog';
import { parentIdOf, type PhotoEntry, type ReadError } from '@prism/shared';

// A file's inode is its number on its disk, which a rename or move keeps.

// How many entries a read hands the catalog at once, so a large folder shows up bit by bit while
// it is read.
const WRITE_CHUNK = 256;

/**
 * Whether a listed entry differs from what the catalog knows of it.
 * - The inode counts, so a catalog from before inodes were kept learns each one as its folder
 *   is read.
 * - An entry that was listed but could not be looked at says nothing new about one the catalog
 *   knows, so the catalog keeps its size and times, and with them its details. That happens to
 *   names SMB can't look up (see disk/read-folder.ts), and when the volume goes away partway
 *   through a read.
 */
export function hasChanged(known: CatalogEntry | undefined, entry: PhotoEntry) {
  if (!entry.metadata && known?.kind === entry.kind) {
    return false;
  }
  return (
    known?.kind !== entry.kind ||
    known.size !== (entry.metadata?.size ?? null) ||
    known.modifiedMs !== (entry.metadata?.modifiedMs ?? null) ||
    known.inode !== (entry.metadata?.inode ?? null)
  );
}

/** What a folder's read found, and how it ended. */
export interface EntriesRead {
  /** The entries that could not be read. */
  errors: ReadError[];
  /** Whether any `.xmp` sidecar failed to stat during the read, so existing sidecars stay intact. */
  hasUnreadableSidecar: boolean;
  /** Pairable photos seen in the folder, for in-memory sidecar pairing. */
  photos: PairableEntry[];
  /** Companion `.xmp` sidecars seen in the folder; never inserted into `entries`. */
  sidecars: ListedSidecar[];
  /** The folders listed. */
  subfolders: string[];
  /**
   * How the read ended: `read` if it got to the end, with the folder's times if it had one, or
   * `failed` with the error it stopped at. What it found before failing is kept above.
   */
  outcome: { kind: 'read'; times: FolderTimes | null } | { kind: 'failed'; error: unknown };
}

function sidecarFrom(entry: PhotoEntry): ListedSidecar | null {
  if (!entry.metadata) {
    return null;
  }
  return {
    inode: entry.metadata.inode ?? null,
    modifiedMs: entry.metadata.modifiedMs,
    name: entry.name,
    size: entry.metadata.size,
  };
}

/**
 * Hands `write` the entries of a folder's read, `parts`, that differ from what the catalog has of
 * them in `known`, a chunk at a time, and returns what the read found.
 * - `.xmp` sidecar files are collected in memory for pairing and never written to `entries`.
 * - Each listed entry is taken out of `known`, so what is left there is gone from the folder.
 * - What was read before a failure is still written and returned.
 */
export async function writeChangedEntries(
  parts: AsyncIterable<FolderReadPart>,
  known: Map<string, CatalogEntry>,
  write: (listed: PhotoEntry[]) => void,
): Promise<EntriesRead> {
  const errors: ReadError[] = [];
  const photos: PairableEntry[] = [];
  const sidecars: ListedSidecar[] = [];
  const subfolders: string[] = [];
  let changed: PhotoEntry[] = [];
  let hasUnreadableSidecar = false;
  let times: FolderTimes | null = null;
  try {
    for await (const part of parts) {
      if (part.kind === 'folder-times') {
        ({ times } = part);
        continue;
      }
      if (part.kind === 'error') {
        errors.push(part.error);
        continue;
      }
      const { entry } = part;
      if (entry.kind !== 'directory' && isSidecarName(entry.name)) {
        const listedSidecar = sidecarFrom(entry);
        if (listedSidecar) {
          sidecars.push(listedSidecar);
        } else {
          hasUnreadableSidecar = true;
        }
        continue;
      }
      if (entry.kind === 'directory') {
        subfolders.push(entry.id);
      } else if (isPairablePhoto(entry)) {
        photos.push({ id: entry.id, kind: entry.kind, name: entry.name });
      }
      if (hasChanged(known.get(entry.id), entry)) {
        changed.push(entry);
      }
      if (changed.length >= WRITE_CHUNK) {
        write(changed);
        changed = [];
      }
      known.delete(entry.id);
    }
  } catch (error) {
    return {
      errors,
      hasUnreadableSidecar,
      outcome: { error, kind: 'failed' },
      photos,
      sidecars,
      subfolders,
    };
  } finally {
    // What was read before a failure still holds.
    if (changed.length > 0) {
      write(changed);
    }
  }
  return {
    errors,
    hasUnreadableSidecar,
    outcome: { kind: 'read', times },
    photos,
    sidecars,
    subfolders,
  };
}

/**
 * The folders whose rows `writes` would have changed. They must be read again if the writes failed.
 */
export function foldersWrittenBy(writes: CatalogWrite[]): string[] {
  return writes.flatMap((write) => {
    switch (write.kind) {
      case 'list': {
        return write.entries.map((entry) => entry.parentId);
      }
      case 'remove':
      case 'clearSidecars': {
        return write.ids.map((id) => parentIdOf(id));
      }
      case 'upsertSidecars': {
        return write.sidecars.map((sidecar) => parentIdOf(sidecar.id));
      }
      case 'markIndexed': {
        return [write.folderId];
      }
      default: {
        return [];
      }
    }
  });
}
