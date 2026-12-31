import { details, entry, openCatalog, openDatabase } from '#__tests__/fixtures';
import { explainPlans } from '#__tests__/query-plans';
import { entryAt } from '#repositories/entries/photo-entries';
import { type SidecarTags, sidecarTagsOf } from '#repositories/entry-sidecar-tags';
import { tagsByIds } from '#repositories/entry-tags';
import type { CatalogWrite } from '#services/writes/write-catalog';
import type { PhotoExif } from '@prism/shared';
import { expect, test } from 'vitest';

/** The writes of a read of the sidecar of `id`, which gives the photo `metadata`. */
function sidecarOf(id: string, metadata?: SidecarTags): CatalogWrite[] {
  const file = { id, sidecarModifiedMs: 1000, sidecarSize: 400 };
  return [
    { kind: 'upsertSidecars', sidecars: [{ ...file, sidecarInode: '1', sidecarName: 'a.xmp' }] },
    {
      adjustments: [
        {
          ...file,
          adjustmentsHash: null,
          adjustmentsJson: metadata ? JSON.stringify({ metadata }) : null,
          hasUnsupported: false,
          readState: 1,
          source: 'sidecar',
        },
      ],
      kind: 'storeAdjustments',
    },
  ];
}

const detailsOf = (id: string, exif: PhotoExif): CatalogWrite => ({
  details: [details(id, exif)],
  kind: 'storeDetails',
});

/** A catalog with `id` listed, and how it shows the photo's rating and tags after `writes`. */
function catalogOf(id: string) {
  const { db, library, write } = openCatalog();
  write([{ entries: [entry(id)], kind: 'list' }]);
  return (writes: CatalogWrite[]) => {
    const { changed } = write(writes);
    const { exif, rating } = entryAt(db, library, id) ?? {};
    return {
      changed,
      filterTags: tagsByIds(db, library, [id]).get(id)?.toSorted() ?? [],
      rating,
      tags: exif?.tags,
    };
  };
}

const inFile: PhotoExif = { camera: 'Canon EOS R5', rating: 2, tags: ['Own'] };
const inSidecar: SidecarTags = { keywords: ['Sea', 'Trips'], rating: 5 };
const ofSidecar = { filterTags: ['Sea', 'Trips'], rating: 5, tags: ['Sea', 'Trips'] };
const ofFile = { filterTags: ['Own'], rating: 2, tags: ['Own'] };

test.each([
  ['before', [...sidecarOf('a.cr3', inSidecar), detailsOf('a.cr3', inFile)]],
  ['after', [detailsOf('a.cr3', inFile), ...sidecarOf('a.cr3', inSidecar)]],
])('a RAW photo shows its sidecar’s rating and keywords, read %s its own', (_when, writes) => {
  const showAfter = catalogOf('a.cr3');
  expect(showAfter(writes)).toEqual({ ...ofSidecar, changed: true });
  // The same again changes nothing.
  expect(showAfter([detailsOf('a.cr3', inFile)]).changed).toBe(false);
});

test('what a sidecar stops saying comes back from the photo’s own file', () => {
  const showAfter = catalogOf('a.cr3');
  showAfter([detailsOf('a.cr3', inFile), ...sidecarOf('a.cr3', inSidecar)]);
  expect(showAfter(sidecarOf('a.cr3', { rating: 4 }))).toMatchObject({ ...ofFile, rating: 4 });
  expect(showAfter(sidecarOf('a.cr3'))).toMatchObject(ofFile);
  showAfter(sidecarOf('a.cr3', inSidecar));
  expect(showAfter([{ ids: ['a.cr3'], kind: 'clearSidecars' }])).toMatchObject(ofFile);
});

test('another photo shows its own file’s, and its sidecar’s where the file has none', () => {
  const showAfter = catalogOf('a.jpg');
  expect(
    showAfter([detailsOf('a.jpg', { rating: 2 }), ...sidecarOf('a.jpg', inSidecar)]),
  ).toMatchObject({ ...ofSidecar, rating: 2 });
});

test('a RAW photo whose own details are still to read, or can’t be, shows its sidecar’s', () => {
  const showAfter = catalogOf('a.cr3');
  expect(showAfter(sidecarOf('a.cr3', inSidecar))).toMatchObject({ rating: 5 });
  expect(
    showAfter([{ files: [{ id: 'a.cr3', modifiedMs: 1000, size: 50 }], kind: 'markUnreadable' }]),
  ).toMatchObject(ofSidecar);
});

test('a sidecar’s rating and keywords are found by the entry’s number', () => {
  const database = openDatabase();
  const { db } = openCatalog('/library', database);
  const plans = explainPlans(database, () => {
    sidecarTagsOf(db, 1);
  });
  expect(plans).toEqual([
    expect.stringMatching(/SEARCH entry_adjustments USING INTEGER PRIMARY KEY \(rowid=\?\)/u),
  ]);
});
