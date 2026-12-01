import type { FolderReadPart } from '#photos/worker/disk/read-folder';
import type { CatalogEntry, CatalogWrite, FolderTimes } from '@prism/catalog';
import type { PhotoEntry, ReadError } from '@prism/shared';
import path from 'node:path';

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
  /** The folders listed. */
  subfolders: string[];
  /**
   * How the read ended: `read` if it got to the end, with the folder's times if it had one, or
   * `failed` with the error it stopped at. What it found before failing is kept above.
   */
  outcome: { kind: 'read'; times: FolderTimes | null } | { kind: 'failed'; error: unknown };
}

/**
 * Hands `write` the entries of a folder's read, `parts`, that differ from what the catalog has of
 * them in `known`, a chunk at a time, and returns what the read found.
 * - Each listed entry is taken out of `known`, so what is left there is gone from the folder.
 * - What was read before a failure is still written and returned.
 */
export async function writeChangedEntries(
  parts: AsyncIterable<FolderReadPart>,
  known: Map<string, CatalogEntry>,
  write: (listed: PhotoEntry[]) => void,
): Promise<EntriesRead> {
  const errors: ReadError[] = [];
  const subfolders: string[] = [];
  let changed: PhotoEntry[] = [];
  let times: FolderTimes | null = null;
  try {
    for await (const part of parts) {
      switch (part.kind) {
        case 'folder-times': {
          ({ times } = part);
          break;
        }
        case 'error': {
          errors.push(part.error);
          break;
        }
        default: {
          const { entry } = part;
          if (entry.kind === 'directory') {
            subfolders.push(entry.id);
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
      }
    }
  } catch (error) {
    return { errors, outcome: { error, kind: 'failed' }, subfolders };
  } finally {
    // What was read before a failure still holds.
    if (changed.length > 0) {
      write(changed);
    }
  }
  return { errors, outcome: { kind: 'read', times }, subfolders };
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
      case 'remove': {
        return write.ids.map((id) => path.dirname(id));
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
