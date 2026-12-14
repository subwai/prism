import { readFolder } from '#disk/read-folder';
import { PhotoLibrary } from '#library/library';
import { prepareIndex, prepareRatings } from '@prism/catalog';
import { emptyFilter, parentIdOf } from '@prism/shared';
import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { onTestFinished, vi } from 'vitest';

export async function folder(prefix: string) {
  const made = await mkdtemp(path.join(tmpdir(), prefix));
  onTestFinished(() => rm(made, { force: true, recursive: true }));
  return realpath(made);
}

export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Opens the library at `root` on the catalog kept in `catalog`, as each launch does, `atMs` from
 * now if given.
 */
export function launch(root: string, catalog: string, atMs = 0) {
  const library = PhotoLibrary.open(root, {
    files: {
      index: prepareIndex(path.join(catalog, 'index.db')),
      ratings: prepareRatings(path.join(catalog, 'ratings.db')),
    },
    now: () => Date.now() + atMs,
  });
  onTestFinished(() => library.close());
  return library;
}

/** The folders listed since the last call, as a test that mocks `readFolder` sees them. */
export function listed() {
  const ids = vi.mocked(readFolder).mock.calls.map(([, directoryId]) => directoryId);
  vi.mocked(readFolder).mockClear();
  return ids.toSorted();
}

/**
 * The entries of `folderId` as the catalog has them now, folders first and then by name, read
 * through a view of the folder in the catalog.
 */
export async function listedIn(library: PhotoLibrary, folderId: string) {
  const viewId = randomUUID();
  const { version, count } = await library.catalog.call('openView', viewId, {
    descending: false,
    directoryId: folderId,
    filter: emptyFilter(),
    recursive: false,
    search: '',
    show: 'all',
    sort: 'name',
    suggesting: false,
  });
  const rows = await library.catalog.call('viewRows', viewId, version, 0, count);
  await library.catalog.call('closeView', viewId);
  return rows ?? [];
}

/**
 * The entries of `folderId` once the catalog holds what its reads wrote, which a launch's walk
 * settles before; it is read first unless this session read it.
 */
export async function entriesIn(library: PhotoLibrary, folderId: string) {
  await library.readFolder(folderId);
  return listedIn(library, folderId);
}

export async function sizeIn(library: PhotoLibrary, id: string) {
  const entries = await entriesIn(library, parentIdOf(id));
  return entries.find((entry) => entry.id === id)?.metadata?.size;
}

export function idsOf(entries: { id: string }[]) {
  return entries.map((entry) => entry.id);
}
