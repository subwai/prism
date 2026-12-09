import { changedAt, details, entry, openCatalog, spec } from '#__tests__/fixtures';
import { entryNumberOf } from '#repositories/entries/entries';
import {
  detailsQueue,
  nextUnread,
  skip,
  stopSkipping,
  updateQueuedViews,
} from '#services/details/details-queue';
import { expect, test } from 'vitest';

/** A catalog of a photo in folder `z`, listed first, then six in folder `a`. */
function catalogOfTwoFolders() {
  const catalog = openCatalog();
  catalog.write([{ entries: [entry('z/library.jpg')], kind: 'list' }]);
  catalog.write([
    {
      entries: Array.from({ length: 6 }, (_photo, index) => entry(`a/${index}.jpg`)),
      kind: 'list',
    },
  ]);
  return catalog;
}

test('details are read for what the window shows, then the library in its own order', () => {
  const catalog = catalogOfTwoFolders();
  const views = catalog.views();
  const queue = detailsQueue();
  const { version } = views.openNow('view', spec({ descending: true, directoryId: 'a' }));
  views.rows('view', version, 0, 2);
  const queued = updateQueuedViews([], views.byUse());
  const ids = (limit: number) =>
    nextUnread(catalog.db, catalog.library, { limit, queue, views: queued }).map(({ id }) => id);
  expect(ids(2)).toEqual(['a/4.jpg', 'a/5.jpg']);
  // The view is sorted by name, which reads no details, so the library's order follows.
  expect(ids(4).slice(2)).toEqual(['z/library.jpg', 'a/0.jpg']);
  expect(ids(10)).toHaveLength(7);
  // Photos that could not be read wait for a read that lists them afresh.
  const unreadable = entryNumberOf(catalog.db, catalog.library, 'a/4.jpg') ?? 0;
  skip(queue, [unreadable]);
  expect(ids(10)).not.toContain('a/4.jpg');
  stopSkipping(queue, [unreadable]);
  expect(ids(1)).toEqual(['a/4.jpg']);
});

test('a view sorted by what details hold has the rest of its photos read in its order', () => {
  const catalog = catalogOfTwoFolders();
  const views = catalog.views();
  const { version } = views.openNow('view', spec({ directoryId: 'a', sort: 'taken' }));
  views.rows('view', version, 0, 1);
  const queued = updateQueuedViews([], views.byUse());
  const ids = nextUnread(catalog.db, catalog.library, {
    limit: 7,
    queue: detailsQueue(),
    views: queued,
  }).map(({ id }) => id);
  expect(ids.slice(0, 6).every((id) => id.startsWith('a/'))).toBe(true);
  expect(ids.at(-1)).toBe('z/library.jpg');
});

test('the library is looked through once, then again from the start', () => {
  const catalog = openCatalog();
  catalog.write([{ entries: ['a.jpg', 'b.jpg', 'c.jpg'].map((id) => entry(id)), kind: 'list' }]);
  const queue = detailsQueue();
  const next = () =>
    nextUnread(catalog.db, catalog.library, { limit: 2, queue, views: [] }).map(({ id }) => id);
  expect(next()).toEqual(['a.jpg', 'b.jpg']);
  catalog.write([{ details: [details('a.jpg', {}), details('b.jpg', {})], kind: 'storeDetails' }]);
  expect(next()).toEqual(['c.jpg']);
  catalog.write([{ details: [details('c.jpg', {})], kind: 'storeDetails' }]);
  expect(next()).toEqual([]);

  // A file that changed is read again, though the library was looked through past it.
  catalog.write([{ entries: [entry('a.jpg', { metadata: changedAt(9, 1) })], kind: 'list' }]);
  expect(next()).toEqual(['a.jpg']);
});
