import { details, entry, filtered, openCatalog, openView, spec } from '#__tests__/fixtures';
import { expect, test } from 'vitest';

/** Photos with what a site counted of them, by name, and a folder and a photo without. */
function catalogWithSiteCounts() {
  const catalog = openCatalog();
  const counted = {
    'a.jpg': { approvalPercent: 90, likeCount: 50, viewCount: 1000 },
    'b.jpg': { likeCount: 300, viewCount: 2000 },
    'c.jpg': { likeCount: 5, viewCount: 0 },
    'd.jpg': { approvalPercent: 99.5, viewCount: 150_000 },
  };
  catalog.write([
    {
      entries: ['Album', 'none.jpg', ...Object.keys(counted)].map((id) => entry(id)),
      kind: 'list',
    },
    {
      details: Object.entries(counted).map(([id, counts]) =>
        details(id, { siteCounts: { countedMs: 1, ...counts } }),
      ),
      kind: 'storeDetails',
    },
  ]);
  return catalog;
}

test('a sort by a site count puts files without it last, whichever the direction', () => {
  const catalog = catalogWithSiteCounts();
  expect(openView(catalog, { sort: 'likes' })).toEqual([
    'Album',
    'c.jpg',
    'a.jpg',
    'b.jpg',
    'd.jpg',
    'none.jpg',
  ]);
  expect(openView(catalog, { descending: true, sort: 'likes' })).toEqual([
    'Album',
    'b.jpg',
    'a.jpg',
    'c.jpg',
    'd.jpg',
    'none.jpg',
  ]);
  expect(openView(catalog, { descending: true, show: 'media', sort: 'views' })).toEqual([
    'd.jpg',
    'b.jpg',
    'a.jpg',
    'c.jpg',
    'none.jpg',
  ]);
  expect(openView(catalog, { show: 'media', sort: 'approval' })).toEqual([
    'a.jpg',
    'd.jpg',
    'b.jpg',
    'c.jpg',
    'none.jpg',
  ]);
  // Likes per view needs likes and more than no views: a.jpg 5%, b.jpg 15%.
  expect(openView(catalog, { descending: true, show: 'media', sort: 'likesPerView' })).toEqual([
    'b.jpg',
    'a.jpg',
    'c.jpg',
    'd.jpg',
    'none.jpg',
  ]);
});

test('a site count’s filter lets through files with at least its lowest minimum', () => {
  const catalog = catalogWithSiteCounts();
  expect(openView(catalog, filtered({ views: ['1000'] }))).toEqual(['a.jpg', 'b.jpg', 'd.jpg']);
  expect(openView(catalog, filtered({ views: ['100000', '10000'] }))).toEqual(['d.jpg']);
  expect(openView(catalog, filtered({ likes: ['100'] }))).toEqual(['b.jpg']);
  expect(openView(catalog, filtered({ approval: ['95'] }))).toEqual(['d.jpg']);
  expect(openView(catalog, filtered({ likesPerView: ['0.05'] }))).toEqual(['a.jpg', 'b.jpg']);
  expect(openView(catalog, filtered({ likesPerView: ['0.1'], views: ['1000'] }))).toEqual([
    'b.jpg',
  ]);

  const views = catalog.views();
  views.openNow('view', spec());
  expect(views.facets('view')).toMatchObject({
    approval: [
      { count: 1, value: '99' },
      { count: 1, value: '95' },
      { count: 2, value: '90' },
      { count: 2, value: '80' },
      { count: 2, value: '70' },
      { count: 2, value: '50' },
    ],
    likesPerView: [
      { count: 1, value: '0.1' },
      { count: 2, value: '0.05' },
      { count: 2, value: '0.02' },
      { count: 2, value: '0.01' },
    ],
    views: [
      { count: 1, value: '100000' },
      { count: 1, value: '10000' },
      { count: 3, value: '1000' },
      { count: 3, value: '100' },
    ],
  });
});

test('files with equal counts sort by name, in either direction', () => {
  const catalog = openCatalog();
  const names = ['c.jpg', 'a.jpg', 'b.jpg'];
  catalog.write([
    { entries: names.map((id) => entry(id)), kind: 'list' },
    {
      details: names.map((id) => details(id, { siteCounts: { countedMs: 1, likeCount: 7 } })),
      kind: 'storeDetails',
    },
  ]);
  expect(openView(catalog, { sort: 'likes' })).toEqual(['a.jpg', 'b.jpg', 'c.jpg']);
  expect(openView(catalog, { descending: true, sort: 'likes' })).toEqual([
    'c.jpg',
    'b.jpg',
    'a.jpg',
  ]);
});
