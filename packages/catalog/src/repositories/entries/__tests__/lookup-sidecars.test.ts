import { entry, openCatalog } from '#__tests__/fixtures';
import { STANDALONE_ROOT } from '#database/connections';
import {
  findCatalogSidecarInFolder,
  listCatalogEntriesAfter,
  listCatalogEntriesInFolder,
} from '#repositories/entries/lookup-entries';
import { expect, test } from 'vitest';

/** The sidecar called `sidecarName`, as the indexer pairs it with the photo `id`. */
function sidecarOf(id: string, sidecarName: string) {
  return {
    id,
    sidecarInode: '7',
    sidecarModifiedMs: 5000,
    sidecarName,
    sidecarSize: 300,
  };
}

test('finds sidecars by name, and lists them with their photos', () => {
  const { db, write } = openCatalog(STANDALONE_ROOT);
  write([
    { entries: ['a.CR3', 'a.JPG', 'ab.jpg', 'b.jpg'].map((name) => entry(name)), kind: 'list' },
    {
      kind: 'upsertSidecars',
      sidecars: [sidecarOf('a.CR3', 'a.xmp'), sidecarOf('b.jpg', 'b.jpg.XMP')],
    },
  ]);
  const find = (sidecarName: string) =>
    findCatalogSidecarInFolder(db, { folderId: '.', sidecarName });

  expect(find('a.xmp')).toEqual({ modifiedMs: 5000, name: 'a.xmp', size: 300 });
  expect(find('b.jpg.XMP')).toMatchObject({ name: 'b.jpg.XMP' });
  expect([find('ab.xmp'), find('b.xmp')]).toEqual([null, null]);
  const listed = listCatalogEntriesAfter(db, { after: 0, limit: 10 });
  expect(listed.map(({ id, sidecar }) => [id, sidecar?.name ?? null])).toEqual([
    ['a.CR3', 'a.xmp'],
    ['a.JPG', null],
    ['ab.jpg', null],
    ['b.jpg', 'b.jpg.XMP'],
  ]);
  expect(listCatalogEntriesInFolder(db, '.')).toEqual(expect.arrayContaining(listed));
});
