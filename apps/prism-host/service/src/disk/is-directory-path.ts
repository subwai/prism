import { stat } from 'node:fs/promises';

/** Whether there is a folder at a path. One that can't be looked up counts as none. */
export async function isDirectoryPath(targetPath: string): Promise<boolean> {
  try {
    const info = await stat(targetPath);
    return info.isDirectory();
  } catch {
    return false;
  }
}
