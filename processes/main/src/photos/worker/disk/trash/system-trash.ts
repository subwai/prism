import { isPathFree } from '#photos/worker/disk/trash/entry-moves';
import { restoreItem, trashItem } from '@prism/trash';

/** Moves `file` to the system's Trash, and resolves with where it landed there. */
export function moveToSystemTrash(file: string): Promise<string> {
  return trashItem(file);
}

/** Moves what the system's Trash holds at `landed` back to `to`, refusing with `EEXIST` if taken. */
export async function putBackFromSystemTrash(landed: string, to: string): Promise<void> {
  // `@prism/trash` uses a plain rename alongside dropping Trash metadata, so check `to` first.
  if (!(await isPathFree(to))) {
    const error = new Error(
      `EEXIST: file already exists, restore '${to}'`,
    ) as NodeJS.ErrnoException;
    error.code = 'EEXIST';
    throw error;
  }
  await restoreItem(landed, to);
}
