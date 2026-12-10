import { beforeFolders, writeBeforeFolders } from '#__tests__/before-folders';
import { details, entry, filtered, spec } from '#__tests__/fixtures';
import { catalogDatabase } from '#database/catalog-database';
import { STANDALONE_ROOT } from '#database/connections';
import { openIndexToWrite, prepareHostCatalog } from '#database/photo-index/open';
import { readCatalogMeta } from '#repositories/catalog-meta';
import { Catalog } from '#threads/client';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

async function hostCatalogFile() {
  const directory = await mkdtemp(path.join(tmpdir(), 'host-catalog-'));
  onTestFinished(() => rm(directory, { force: true, recursive: true }));
  return path.join(directory, 'host-library.db');
}

test('standalone per-host catalog stores library-relative paths and embedded folder ratings', async () => {
  const file = await hostCatalogFile();
  const prepared = prepareHostCatalog(file);
  expect(prepared).toEqual({ files: { file, kind: 'standalone' }, kind: 'ready' });

  const catalog = Catalog.inProcess(prepared.files, '/ignored-client-root');
  onTestFinished(() => catalog.close());
  expect(catalog.isReadOnly).toBe(false);

  catalog.write({
    entries: [entry('Trips'), entry('Trips/2026'), entry('Trips/2026/beach.jpg'), entry('Work')],
    kind: 'list',
  });
  catalog.write({
    details: [details('Trips/2026/beach.jpg', { rating: 5 })],
    kind: 'storeDetails',
  });
  await catalog.committed();
  await catalog.call('rate', 'Trips', 4);
  await catalog.call('rate', 'Trips/2026', 3);

  expect(await catalog.call('entryAt', 'Trips')).toMatchObject({ id: 'Trips', rating: 4 });
  expect(await catalog.call('entryAt', 'Trips/2026')).toMatchObject({
    id: 'Trips/2026',
    rating: 3,
  });

  // Views and filters read embedded folder ratings without any separate ratings.db.
  const view = await catalog.call('openView', 'rated', spec(filtered({ rating: ['min4'] })));
  const rows = await catalog.call('viewRows', 'rated', view.version, 0, view.count);
  expect(rows?.map((row) => row.id)).toEqual(['Trips']);
  await catalog.call('closeView', 'rated');

  // Moving a folder moves its embedded folder ratings by relative path too.
  expect(await catalog.call('move', 'Trips', 'Travel')).toBe(true);
  expect(await catalog.call('entryAt', 'Travel')).toMatchObject({ id: 'Travel', rating: 4 });
  expect(await catalog.call('entryAt', 'Travel/2026')).toMatchObject({
    id: 'Travel/2026',
    rating: 3,
  });

  // Reopening under any root string reuses the single standalone library row (`/`).
  await catalog.close();
  const reopened = Catalog.inProcess(prepared.files, '/completely-different-root');
  onTestFinished(() => reopened.close());
  expect(await reopened.call('entryAt', 'Travel')).toMatchObject({ id: 'Travel', rating: 4 });
  expect(await reopened.call('entryAt', 'Travel/2026/beach.jpg')).toMatchObject({
    id: 'Travel/2026/beach.jpg',
    rating: 5,
  });

  const raw = openIndexToWrite(file);
  onTestFinished(() => raw.close());
  expect(raw.prepare('SELECT root FROM libraries').all()).toEqual([{ root: STANDALONE_ROOT }]);
});

test('host catalog with newer migrations opens read-only and refuses writes instead of using memory', async () => {
  const file = await hostCatalogFile();
  const initial = prepareHostCatalog(file);
  expect(initial.kind).toBe('ready');

  const seeded = Catalog.inProcess(initial.files, STANDALONE_ROOT);
  seeded.write({ entries: [entry('Trips'), entry('Trips/a.jpg')], kind: 'list' });
  await seeded.committed();
  await seeded.call('rate', 'Trips', 5);
  await seeded.close();

  // Simulate a newer build applying an unknown future migration.
  const futureMigration = '29991231235959_future-feature';
  const raw = openIndexToWrite(file);
  raw
    .prepare('INSERT INTO __drizzle_migrations (hash, created_at, name) VALUES (?, ?, ?)')
    .run('future-hash', Date.now(), futureMigration);
  raw.close();

  const beforeStat = await stat(file);
  const prepared = prepareHostCatalog(file);
  expect(prepared).toEqual({
    files: { file, kind: 'standalone', readOnly: true },
    kind: 'readOnlyNewer',
    unknownMigrations: [futureMigration],
  });

  const catalog = Catalog.inProcess(prepared.files, STANDALONE_ROOT);
  onTestFinished(() => catalog.close());
  expect(catalog.isReadOnly).toBe(true);

  // Reading entries, embedded ratings, and views works read-only.
  expect(await catalog.call('entryAt', 'Trips')).toMatchObject({ id: 'Trips', rating: 5 });
  expect(await catalog.call('entryAt', 'Trips/a.jpg')).toMatchObject({ id: 'Trips/a.jpg' });
  const view = await catalog.call('openView', 'v1', spec({ directoryId: 'Trips' }));
  expect(view.count).toBe(1);
  await catalog.call('closeView', 'v1');

  // Every mutating operation is rejected cleanly.
  await expect(catalog.call('rate', 'Trips', 1)).rejects.toThrow(/read-only/u);
  await expect(catalog.call('move', 'Trips', 'Other')).rejects.toThrow(/read-only/u);
  await expect(catalog.call('rotateEpoch')).rejects.toThrow(/read-only/u);
  await expect(catalog.call('pruneRemovedRows')).rejects.toThrow(/read-only/u);

  // The file inode and future migration remain untouched on disk.
  expect((await stat(file)).ino).toBe(beforeStat.ino);
});

test('prepareHostCatalog recovers a corrupt file and upgrades an older catalog with catalog_meta', async () => {
  const corrupt = await hostCatalogFile();
  await writeFile(corrupt, 'not a valid sqlite catalog file at all');
  const recovered = prepareHostCatalog(corrupt);
  expect(recovered.kind).toBe('ready');

  const older = await hostCatalogFile();
  const oldDb = beforeFolders(older);
  oldDb.prepare('INSERT INTO libraries (root, used_ms) VALUES (?, 0)').run('/library');
  writeBeforeFolders(oldDb, 1, ['Trips', 'Trips/a.jpg']);
  oldDb.close();

  let upgraded = false;
  const prepared = prepareHostCatalog(older, () => {
    upgraded = true;
  });
  expect(upgraded).toBe(true);
  expect(prepared.kind).toBe('ready');

  const db = openIndexToWrite(older);
  onTestFinished(() => db.close());
  const meta = readCatalogMeta(catalogDatabase(db));
  expect(meta?.epoch.length).toBeGreaterThan(0);
  expect(meta?.changeNumber).toBe(0);
  expect(meta?.schemaVersion).toBe(1);
});
