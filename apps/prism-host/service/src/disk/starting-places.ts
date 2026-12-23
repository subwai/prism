import { isDirectoryPath } from '#disk/is-directory-path';
import { readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

/** A place to start browsing from: a disk, or a folder people keep photos in. */
export interface StartingPlace {
  name: string;
  path: string;
  isDrive?: boolean;
}

async function listWindowsDrives(): Promise<StartingPlace[]> {
  const candidates = Array.from(
    { length: 26 },
    (_unused, index) => `${String.fromCodePoint(65 + index)}:\\`,
  );
  const exists = await Promise.all(candidates.map((drivePath) => isDirectoryPath(drivePath)));
  return candidates
    .filter((_drive, index) => exists[index] === true)
    .map((drivePath) => ({ isDrive: true, name: drivePath, path: drivePath }));
}

async function listUnixMountRoots(): Promise<StartingPlace[]> {
  const startupDisk = { isDrive: true, name: '/', path: '/' };
  const roots: StartingPlace[] = [startupDisk];
  const mountDirs = process.platform === 'darwin' ? ['/Volumes'] : ['/mnt', '/media'];

  for (const mountDir of mountDirs) {
    let entries;
    try {
      entries = await readdir(mountDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = path.join(mountDir, entry.name);
      if (!(await isDirectoryPath(fullPath))) {
        continue;
      }
      // On macOS, `/Volumes/Macintosh HD` is a symlink back to `/`, so it only gives its name.
      try {
        if ((await realpath(fullPath)) === '/') {
          startupDisk.name = entry.name;
          continue;
        }
      } catch {
        continue;
      }
      roots.push({ isDrive: true, name: entry.name, path: fullPath });
    }
  }

  return roots;
}

/**
 * The home folder of the user the host runs as, and Pictures in it. Empty for a host that runs
 * as a system service, whose own home holds no one's photos.
 */
export async function listPersonalFolders(home: string = homedir()): Promise<StartingPlace[]> {
  const isSomeonesHome = ['Users', 'home'].includes(path.basename(path.dirname(home)));
  if (!isSomeonesHome) {
    return [];
  }
  const places: StartingPlace[] = [];
  for (const folder of [home, path.join(home, 'Pictures')]) {
    if (await isDirectoryPath(folder)) {
      places.push({ name: path.basename(folder), path: folder });
    }
  }
  return places;
}

/** The disks of this computer. */
export function listDrives(): Promise<StartingPlace[]> {
  return process.platform === 'win32' ? listWindowsDrives() : listUnixMountRoots();
}
