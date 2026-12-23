import { openHostDatabase } from '#database/open';
import { type FakePrimary, LIBRARY_ID, OWNERS } from '#mirror/__tests__/fake-primary';
import type { Mirror } from '#mirror/mirror';
import { claimMirrorFolder } from '#mirror/mirror-folder';
import { MirrorPuller } from '#mirror/mirror-puller';
import { PRISM_MIRROR } from '@prism/media';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { onTestFinished } from 'vitest';

export const NOW_MS = Date.parse('2026-12-23T14:15:30Z');

export async function makeTestFolder(): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), 'prism-mirror-'));
  onTestFinished(() => rm(folder, { force: true, recursive: true }));
  return folder;
}

/** A mirror with an empty library folder of its own. */
export async function makeTestMirror(options: Partial<Mirror> = {}): Promise<Mirror> {
  const mirror: Mirror = {
    db: openHostDatabase(':memory:'),
    folder: await makeTestFolder(),
    identity: { libraryId: LIBRARY_ID, mirrorHostId: 'mirror-1' },
    keptDays: 30,
    minimumFreeBytes: 0,
    nowMs: () => NOW_MS,
    ...options,
  };
  await claimMirrorFolder(mirror.folder, mirror.identity);
  return mirror;
}

/** Runs one whole check of `primary` by `mirror`, and gives the problem it ended with. */
export async function checkOnce(mirror: Mirror, primary: FakePrimary) {
  const puller = makeTestPuller(mirror, primary);
  await puller.underWay;
  const { problem } = puller;
  await puller.close();
  return problem;
}

/** A puller that checks once when made, and again only when asked. */
export function makeTestPuller(mirror: Mirror, primary: FakePrimary): MirrorPuller {
  return new MirrorPuller({
    checkIntervalMs: 60 * 60 * 1000,
    connectPrimary: () => Promise.resolve(primary.connect()),
    listOwners: () => OWNERS,
    mirror,
  });
}

/** Every file in the mirror's copy, by its library path, with its content. */
export async function readLibrary(mirror: Mirror): Promise<Record<string, string>> {
  const files = await readFilesIn(mirror.folder);
  return Object.fromEntries(
    Object.entries(files).filter(([name]) => !name.startsWith(`${PRISM_MIRROR}/`)),
  );
}

/** The files the mirror keeps after replacing or deleting them, by the library path they had. */
export async function readKeptFiles(mirror: Mirror): Promise<Record<string, string>> {
  const files = await readFilesIn(path.join(mirror.folder, PRISM_MIRROR, 'kept'));
  // Each is at `<day>/<time>-<random>/<library path>`.
  return Object.fromEntries(
    Object.entries(files).map(([name, content]) => [name.split('/').slice(2).join('/'), content]),
  );
}

async function readFilesIn(folder: string): Promise<Record<string, string>> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true }).catch(() => []);
  const files = entries.filter((entry) => entry.isFile());
  const contents = await Promise.all(
    files.map(async (entry) => {
      const file = path.join(entry.parentPath, entry.name);
      const name = path.relative(folder, file).split(path.sep).join('/');
      return [name, await readFile(file, 'utf8')] as const;
    }),
  );
  return Object.fromEntries(contents);
}
