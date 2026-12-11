import { lstatExactly } from '#disk/exact-stats';
import { isNotFoundOrNotAFolder } from '#disk/fs-errors';
import { entryKindOf, metadataOf } from '#disk/read-folder';
import { requireString } from '#library/entry-ids';
import type { FileStats } from '@prism/media';
import type { PhotoEntry } from '@prism/shared';
import { realpath } from 'node:fs/promises';
import path from 'node:path';

// `lstat` reads what the disk records of a file: its size, its times and its number on the disk,
// for a link the link itself rather than what it points to.

/** Whether `file` is `root` or inside it. */
function isWithin(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return (
    relative === '' ||
    (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))
  );
}

/** Finds the entry `entryId` on disk, checking it is inside `root`, even after following links. */
export async function resolveIn(root: string, entryId: string): Promise<string> {
  requireString(entryId);
  const candidate = path.resolve(root, entryId);
  if (path.isAbsolute(entryId) || !isWithin(root, candidate)) {
    throw new Error('Entry is outside the selected folder.');
  }
  const canonical = await realpath(candidate);
  if (!isWithin(root, canonical)) {
    throw new Error('Entry resolves outside the selected folder.');
  }
  return canonical;
}

/**
 * Whether `file` exists under this exact spelling. A disk that ignores case, as macOS's and
 * Windows' do by default, still finds `photo.jpg` after it was renamed `Photo.jpg`. Only the
 * real path spells the name as the folder lists it.
 */
async function isListedUnderOwnName(file: string) {
  try {
    return path.basename(await realpath(file)) === path.basename(file);
  } catch {
    return false;
  }
}

/**
 * The entry at `id` inside `root` as a read of its folder would list it, or `null` if there is
 * nothing to list. Rejects for any other failure, such as a volume that does not answer, because
 * that says nothing about whether the entry is there.
 */
export async function entryOnDisk(
  root: string,
  id: string,
  parentId: string,
): Promise<PhotoEntry | null> {
  const file = path.join(root, id);
  let info: FileStats;
  try {
    info = await lstatExactly(file);
  } catch (error) {
    if (isNotFoundOrNotAFolder(error)) {
      return null;
    }
    throw error;
  }
  if (info.isSymbolicLink() || !(await isListedUnderOwnName(file))) {
    return null;
  }
  const name = path.basename(id);
  return { id, kind: entryKindOf(name, info), metadata: metadataOf(info), name, parentId };
}
