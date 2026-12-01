import {
  changedAt,
  details,
  entry,
  filtered,
  openCatalog,
  openView,
  spec,
} from '#__tests__/fixtures';
import { moveStored, rateStored } from '#services/ratings/stored-ratings';
import { expect, test } from 'vitest';

function ratedLibrary() {
  const catalog = openCatalog();
  catalog.write([
    {
      entries: [
        entry('trips'),
        entry('work'),
        entry('beach.jpg'),
        entry('dunes.jpg'),
        entry('sea.jpg'),
        entry('clip.mov', { kind: 'video' }),
      ],
      kind: 'list',
    },
    {
      details: [
        details('beach.jpg', { rating: 5 }),
        details('dunes.jpg', { rating: 2 }),
        details('clip.mov', { rating: 3 }),
      ],
      kind: 'storeDetails',
    },
  ]);
  rateStored(catalog.stored, 'trips', 4);
  // Before videos kept their ratings in their files, the ratings file kept them. Such a rating
  // counts for nothing now.
  rateStored(catalog.stored, 'clip.mov', 1);
  catalog.touch();
  return catalog;
}

test('rows carry ratings, photos and videos from their files and folders from the ratings file', () => {
  const catalog = ratedLibrary();
  const views = catalog.views();
  const { version } = views.openNow('view', spec());
  const rows = views.rows('view', version, 0, 10) ?? [];
  expect(Object.fromEntries(rows.map((row) => [row.id, row.rating]))).toEqual({
    'beach.jpg': 5,
    'clip.mov': 3,
    'dunes.jpg': 2,
    'sea.jpg': undefined,
    trips: 4,
    work: undefined,
  });
});

test('a rating filter lets through what has at least as many stars, folders included', () => {
  const catalog = ratedLibrary();
  expect(openView(catalog, filtered({ rating: ['min3'] }))).toEqual([
    'trips',
    'beach.jpg',
    'clip.mov',
  ]);
  expect(openView(catalog, filtered({ rating: ['min5'] }))).toEqual(['beach.jpg']);
  // Values of one field let an entry through if any does.
  expect(openView(catalog, filtered({ rating: ['min5', 'min2'] }))).toEqual([
    'trips',
    'beach.jpg',
    'clip.mov',
    'dunes.jpg',
  ]);
  // Other filters still leave folders out.
  expect(openView(catalog, filtered({ format: ['Photo'], rating: ['min3'] }))).toEqual([
    'beach.jpg',
  ]);
});

test('a rating filter lets through what has at most as many stars, leaving out the unrated', () => {
  const catalog = ratedLibrary();
  expect(openView(catalog, filtered({ rating: ['max3'] }))).toEqual(['clip.mov', 'dunes.jpg']);
  expect(openView(catalog, filtered({ rating: ['max1'] }))).toEqual([]);
});

test('an unrated filter lets through what has no rating, folders included', () => {
  const catalog = ratedLibrary();
  expect(openView(catalog, filtered({ rating: ['unrated'] }))).toEqual(['work', 'sea.jpg']);
  // Together with at most two stars, as for photos still to sort through.
  expect(openView(catalog, filtered({ rating: ['unrated', 'max2'] }))).toEqual([
    'work',
    'dunes.jpg',
    'sea.jpg',
  ]);
});

test('facets count what each rating filter lets through', () => {
  const catalog = ratedLibrary();
  const views = catalog.views();
  views.openNow('view', spec());
  expect(views.facets('view')?.rating).toEqual([
    { count: 1, value: 'min5' },
    { count: 2, value: 'min4' },
    { count: 3, value: 'min3' },
    { count: 4, value: 'min2' },
    { count: 4, value: 'min1' },
    { count: 3, value: 'max4' },
    { count: 2, value: 'max3' },
    { count: 1, value: 'max2' },
    { count: 2, value: 'unrated' },
  ]);
});

test('a photo rewritten loses the rating its file had until read again', () => {
  const catalog = ratedLibrary();
  catalog.write([
    { entries: [entry('beach.jpg', { metadata: changedAt(2000, 60) })], kind: 'list' },
  ]);
  expect(openView(catalog, filtered({ rating: ['min5'] }))).toEqual([]);
});

test('a kept rating goes when it is taken away', () => {
  const catalog = ratedLibrary();
  rateStored(catalog.stored, 'trips', null);
  catalog.touch();
  expect(openView(catalog, filtered({ rating: ['min4'] }))).toEqual(['beach.jpg']);
});

test('kept ratings follow a rename, with everything inside a folder', () => {
  const catalog = ratedLibrary();
  catalog.write([{ entries: [entry('trips/day one')], kind: 'list' }]);
  rateStored(catalog.stored, 'trips/day one', 1);
  moveStored(catalog.stored, 'trips', 'travel');
  catalog.write([
    { ids: ['trips'], kind: 'remove' },
    { entries: [entry('travel'), entry('travel/day one')], kind: 'list' },
  ]);
  expect(openView(catalog, { ...filtered({ rating: ['min1'] }), recursive: true })).toEqual([
    'travel',
    'travel/day one',
    'beach.jpg',
    'clip.mov',
    'dunes.jpg',
  ]);
});
