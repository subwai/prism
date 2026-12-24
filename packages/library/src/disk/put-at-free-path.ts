import { makeParentFolders } from '#disk/trash/entry-moves';
import { isNameTaken } from '@prism/shared/fs-errors';
import path from 'node:path';

/** `name` as one put back beside the entry that took its place: `photo (restored).jpg`, … */
export function restoredName(name: string, attempt: number) {
  const extension = path.extname(name);
  const stem = extension === name ? name : name.slice(0, name.length - extension.length);
  return `${stem} (restored${attempt > 1 ? ` ${attempt}` : ''})${extension}`;
}

/**
 * Runs `put` at `file`, or under a restored name beside it if that name is already taken (even
 * when another writer claims it mid-flight). Resolves with the path where the entry landed.
 */
export async function putAtFreePath(
  file: string,
  put: (target: string) => Promise<void>,
): Promise<string> {
  await makeParentFolders(file);
  for (let attempt = 0; ; attempt += 1) {
    const target =
      attempt === 0
        ? file
        : path.join(path.dirname(file), restoredName(path.basename(file), attempt));
    try {
      await put(target);
      return target;
    } catch (error) {
      if (isNameTaken(error)) {
        continue;
      }
      throw error;
    }
  }
}
