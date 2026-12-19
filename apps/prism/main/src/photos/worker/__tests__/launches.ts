import type { PhotoLibrary } from '@prism/library';
import { emptyFilter } from '@prism/shared';
import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { onTestFinished } from 'vitest';

export async function folder(prefix: string) {
  const made = await mkdtemp(path.join(tmpdir(), prefix));
  onTestFinished(() => rm(made, { force: true, recursive: true }));
  return realpath(made);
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
