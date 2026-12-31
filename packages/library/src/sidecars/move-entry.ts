import { besideFile, type FileMove, moveWithSidecar } from '#disk/move-with-sidecar';
import type { ListedSidecar } from '#disk/sidecar-file';
import type { PhotoLibrary } from '#library/library';
import { renamedSidecarName } from '#sidecars/renamed-sidecar-name';
import { type FolderChange, joinEntryId, nameOf, parentIdOf, type PhotoEntry } from '@prism/shared';

/** A move inside the library, by the IDs before and after it. */
export interface EntryMove {
  from: string;
  to: string;
}

/** What to move, and how. */
export interface MoveRequest extends EntryMove {
  /** The entry's full paths before and after. */
  files: FileMove;
  /** The photo's sidecar, which goes along and takes the photo's new name; `null` for none. */
  sidecar: ListedSidecar | null;
  /** Moves both on disk and returns whether a sidecar moved; `moveWithSidecar` if left out. */
  moveFiles?: typeof moveWithSidecar;
}

/** What a move did. */
export interface MovedEntry {
  changes: FolderChange[];
  entry: PhotoEntry;
  /** The move of the photo's sidecar, or `null` if none moved. */
  sidecar: EntryMove | null;
}

/**
 * Moves an entry of `library`, and a photo's sidecar with it, on disk and in the catalog. Returns
 * `null` if nothing is there after the move. If the sidecar can't move, neither does the photo.
 */
export async function moveEntry(
  library: PhotoLibrary,
  { files, from, moveFiles = moveWithSidecar, sidecar, to }: MoveRequest,
): Promise<MovedEntry | null> {
  const movedSidecar = sidecar && {
    ...sidecar,
    name: renamedSidecarName({
      newPhotoName: nameOf(to),
      photoName: nameOf(from),
      sidecarName: sidecar.name,
    }),
  };
  const sidecarFiles =
    sidecar && movedSidecar
      ? {
          from: besideFile(files.from, sidecar.name),
          to: besideFile(files.to, movedSidecar.name),
        }
      : null;
  // Its rows and kept ratings move with it, so nothing inside it is read again.
  const moved = await library.move(from, to, async () => {
    const hasMovedSidecar = await moveFiles(files, sidecarFiles);
    return {
      entry: await library.entryAt(to, parentIdOf(to)),
      sidecar: hasMovedSidecar ? movedSidecar : null,
    };
  });
  if (!moved) {
    return null;
  }
  const { changes, entry } = moved;
  return {
    changes,
    entry,
    sidecar:
      sidecar && moved.sidecar
        ? {
            from: joinEntryId(parentIdOf(from), sidecar.name),
            to: joinEntryId(parentIdOf(to), moved.sidecar.name),
          }
        : null,
  };
}
