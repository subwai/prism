import { entry, spec } from '#__tests__/fixtures';
import { catalogDatabase } from '#database/catalog-database';
import { openIndexToWrite } from '#database/photo-index/open';
import { registerLibrary } from '#repositories/libraries';
import {
  addedFile,
  addNote,
  hostCatalogFiles,
  openHostCatalog,
  seen,
  SIGNER,
  trashEdit,
  viewIds,
  viewRows,
} from '#services/outbox/__tests__/outbox-fixtures';
import { folders } from '#threads/__tests__/client-fixtures';
import { defaultTrashChoices, emptyFilter, type ViewSpec } from '@prism/shared';
import { expect, test } from 'vitest';

/** A host connection's catalog of a small library, with its outbox. */
async function library() {
  const catalog = openHostCatalog(hostCatalogFiles());
  catalog.write({
    entries: [
      entry('Trips'),
      entry('Trips/2019'),
      entry('Trips/2019/beach.jpg'),
      entry('Trips/mountain.jpg'),
      entry('apple.jpg'),
      entry('cherry.jpg'),
      entry('elder.jpg'),
    ],
    kind: 'list',
  });
  await catalog.committed();
  return catalog;
}

function filteredBy(filter: Partial<ViewSpec['filter']>): Partial<ViewSpec> {
  return { filter: { ...emptyFilter(), ...filter } };
}

test('a pending rating shows on rows, on the entry and in rating filters', async () => {
  const catalog = await library();
  await addNote(catalog, { file: seen('cherry.jpg'), kind: 'rate-file', rating: 5 });
  await addNote(catalog, {
    folder: { fileIdHint: null, path: 'Trips' },
    kind: 'rate-folder',
    rating: 2,
  });

  expect(await viewRows(catalog)).toMatchObject([
    { id: 'Trips', rating: 2 },
    { id: 'apple.jpg' },
    { id: 'cherry.jpg', rating: 5 },
    { id: 'elder.jpg' },
  ]);
  expect(await catalog.call('entryAt', 'cherry.jpg')).toMatchObject({ rating: 5 });
  expect(await viewIds(catalog, filteredBy({ rating: ['min5'] }))).toEqual(['cherry.jpg']);

  // A later note wins, and clearing the rating takes it out of the filter again.
  await addNote(catalog, { file: seen('cherry.jpg'), kind: 'rate-file', rating: null });
  expect(await viewIds(catalog, filteredBy({ rating: ['min5'] }))).toEqual([]);
  expect(await catalog.call('entryAt', 'cherry.jpg')).not.toHaveProperty('rating');
});

test('a pending rename shows the new name, sorts and searches by it, and in the tree', async () => {
  const catalog = await library();
  await addNote(catalog, { file: seen('apple.jpg'), kind: 'rename-file', newName: 'zebra.jpg' });
  await addNote(catalog, {
    folder: { fileIdHint: null, path: 'Trips/2019' },
    kind: 'rename-folder',
    newName: 'Beach 2019',
  });

  // The renamed photo keeps its ID until the catalog catches up, so the window still finds it.
  expect((await viewRows(catalog)).map(({ id, name }) => [id, name])).toEqual([
    ['Trips', 'Trips'],
    ['cherry.jpg', 'cherry.jpg'],
    ['elder.jpg', 'elder.jpg'],
    ['apple.jpg', 'zebra.jpg'],
  ]);
  expect(await viewIds(catalog, { descending: true })).toEqual([
    'Trips',
    'apple.jpg',
    'elder.jpg',
    'cherry.jpg',
  ]);
  expect(await viewIds(catalog, { search: 'zebra' })).toEqual(['apple.jpg']);
  expect(await viewIds(catalog, { search: 'apple' })).toEqual([]);
  expect(await catalog.call('entryAt', 'apple.jpg')).toMatchObject({ name: 'zebra.jpg' });

  const tree = await catalog.call('listSubfolders', ['Trips']);
  expect(tree.folders).toEqual([['Trips', [['Trips/2019', 'Beach 2019', expect.anything()]]]]);
  const whole = await catalog.listWholeTree();
  expect(whole).toContain('Beach 2019');
});

test('a renamed entry sorts by its new name among a folder tree’s entries', async () => {
  const catalog = await library();
  await addNote(catalog, {
    file: seen('Trips/mountain.jpg'),
    kind: 'rename-file',
    newName: 'alps.jpg',
  });
  expect(
    (await viewRows(catalog, { directoryId: 'Trips', recursive: true, show: 'media' })).map(
      ({ name }) => name,
    ),
  ).toEqual(['alps.jpg', 'beach.jpg']);
});

test('a pending Trash note hides its entries, and everything in its folders, everywhere', async () => {
  const catalog = await library();
  await addNote(catalog, trashEdit(['Trips/2019', 'cherry.jpg']));

  expect(await viewIds(catalog)).toEqual(['Trips', 'apple.jpg', 'elder.jpg']);
  expect(await viewIds(catalog, { recursive: true, show: 'media' })).toEqual([
    'apple.jpg',
    'elder.jpg',
    'Trips/mountain.jpg',
  ]);
  expect(await viewIds(catalog, { recursive: true, search: 'beach' })).toEqual([]);
  expect(await viewIds(catalog, { recursive: true, sort: 'taken' })).toEqual([
    'Trips',
    'apple.jpg',
    'elder.jpg',
    'Trips/mountain.jpg',
  ]);
  expect(await catalog.call('entryAt', 'cherry.jpg')).toBeNull();
  expect(await catalog.call('entryAt', 'Trips/2019/beach.jpg')).toBeNull();
  expect(folders(await catalog.listWholeTree())).toEqual(['Trips']);
  expect((await catalog.call('listSubfolders', ['Trips'])).folders).toEqual([['Trips', []]]);
});

test('a Trash plan leaves out what a pending Trash note already moves, and sees pending ratings', async () => {
  const catalog = await library();
  await addNote(catalog, trashEdit(['Trips/2019']));
  await addNote(catalog, { file: seen('Trips/mountain.jpg'), kind: 'rate-file', rating: 4 });

  const viewId = 'trash';
  const { version } = await catalog.call(
    'openView',
    viewId,
    spec({ directoryId: 'Trips', recursive: true }),
  );
  const plan = await catalog.call('viewTrashPlan', viewId, version, defaultTrashChoices());
  const files = await catalog.call('viewTrashFiles', viewId, version, defaultTrashChoices());
  expect(plan?.targets).toEqual(['Trips/mountain.jpg']);
  expect(files?.trashed.map(({ entry: { id, rating } }) => [id, rating])).toEqual([
    ['Trips/mountain.jpg', 4],
  ]);
});

test('a pending add shows where it will go, sorted, searched, and on its own', async () => {
  const catalog = await library();
  await catalog.call('addFile', { file: addedFile('.', 'banana.jpg', 1500), signer: SIGNER });
  await catalog.call('addFile', { file: addedFile('Trips', 'zz.jpg', 500), signer: SIGNER });

  expect(await viewIds(catalog)).toEqual([
    'Trips',
    'apple.jpg',
    'banana.jpg',
    'cherry.jpg',
    'elder.jpg',
  ]);
  expect(await viewIds(catalog, { directoryId: 'Trips', recursive: true, show: 'media' })).toEqual([
    'Trips/mountain.jpg',
    'Trips/zz.jpg',
    'Trips/2019/beach.jpg',
  ]);
  // Taken, for a file with no details, is when it was last modified: the other photos' 1000,
  // which they then sort by name.
  expect(await viewIds(catalog, { recursive: true, show: 'media', sort: 'taken' })).toEqual([
    'Trips/zz.jpg',
    'apple.jpg',
    'Trips/2019/beach.jpg',
    'cherry.jpg',
    'elder.jpg',
    'Trips/mountain.jpg',
    'banana.jpg',
  ]);
  expect(await viewIds(catalog, { recursive: true, search: 'zz' })).toEqual(['Trips/zz.jpg']);
  expect(await viewIds(catalog, { recursive: true, ...filteredBy({ rating: ['min1'] }) })).toEqual(
    [],
  );
  expect(await viewIds(catalog, { sort: 'likes' })).toEqual([
    'Trips',
    'apple.jpg',
    'cherry.jpg',
    'elder.jpg',
    'banana.jpg',
  ]);
  expect(await catalog.call('entryAt', 'banana.jpg')).toMatchObject({
    id: 'banana.jpg',
    kind: 'image',
    metadata: { modifiedMs: 1500, size: 10 },
  });
});

test('a note gives an open view a new version, which the window reads again', async () => {
  const catalog = await library();
  const viewId = 'open';
  const opened = await catalog.call('openView', viewId, spec());
  const versions: number[] = [];
  catalog.onEvent(({ view }) => versions.push(view.version));

  await addNote(catalog, { file: seen('elder.jpg'), kind: 'rate-file', rating: 3 });
  const refreshed = await catalog.call('refreshView', viewId);
  expect(refreshed?.version).toBeGreaterThan(opened.version);
  expect(versions).toContain(refreshed?.version);
  const rows = await catalog.call('viewRows', viewId, refreshed?.version ?? 0, 0, 10);
  expect(rows?.find(({ id }) => id === 'elder.jpg')).toMatchObject({ rating: 3 });
});

test('notes, which name files with `/`, find their entries in a host catalog that joins names with `\\`', async () => {
  const files = hostCatalogFiles('\\');
  // A Windows host's library, whose folder paths the catalog joins with `\`.
  const database = openIndexToWrite(files.file);
  registerLibrary(catalogDatabase(database), String.raw`C:\Library`);
  database.close();
  const catalog = openHostCatalog(files);
  catalog.write({
    entries: [
      entry('Trips'),
      entry('Trips/2019'),
      entry(String.raw`Trips\2019/beach.jpg`),
      entry(String.raw`Trips\2019/Day 1`),
      entry(String.raw`Trips\2019\Day 1/sunset.jpg`),
      entry('Trips/mountain.jpg'),
    ],
    kind: 'list',
  });
  await catalog.committed();
  expect(await viewIds(catalog, { recursive: true, show: 'media' })).toEqual([
    'Trips/mountain.jpg',
    String.raw`Trips\2019/beach.jpg`,
    String.raw`Trips\2019\Day 1/sunset.jpg`,
  ]);

  await addNote(catalog, { file: seen('Trips/2019/beach.jpg'), kind: 'rate-file', rating: 4 });
  expect(await catalog.call('entryAt', String.raw`Trips\2019/beach.jpg`)).toMatchObject({
    rating: 4,
  });

  await addNote(catalog, trashEdit(['Trips/2019']));
  expect(await viewIds(catalog, { recursive: true, show: 'media' })).toEqual([
    'Trips/mountain.jpg',
  ]);
  expect(await catalog.call('entryAt', String.raw`Trips\2019\Day 1/sunset.jpg`)).toBeNull();
  expect((await catalog.call('listSubfolders', ['Trips'])).folders).toEqual([['Trips', []]]);

  await catalog.call('addFile', { file: addedFile('Trips/2019', 'new.jpg'), signer: SIGNER });
  expect(await catalog.call('entryAt', String.raw`Trips\2019/new.jpg`)).toMatchObject({
    name: 'new.jpg',
  });
});
