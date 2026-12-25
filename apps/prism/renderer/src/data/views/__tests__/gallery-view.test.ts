import { fixture } from '#data/__tests__/fixtures';
import { folderSpec } from '#data/urls';
import { VIEW_PAGE } from '#data/views/gallery-view';
import { MAX_KEPT_PAGES, VIEW_QUERY_GC_MS } from '#data/views/view-page-cache';
import type { PhotoEntry } from '@prism/shared';
import { QueryObserver } from '@tanstack/react-query';
import { afterEach, expect, test, vi } from 'vitest';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function entryAt(index: number): PhotoEntry {
  return { id: `photo-${index}.jpg`, kind: 'image', name: `photo-${index}.jpg`, parentId: '.' };
}

async function openLargeView(pageCount: number) {
  const { api, library } = fixture();
  const totalEntries = pageCount * VIEW_PAGE;
  api.openView.mockResolvedValue({
    count: totalEntries,
    error: null,
    errorCount: 0,
    loading: false,
    unread: 0,
    unsupported: 0,
    version: 1,
    viewId: 'large-view',
  });
  api.viewRows.mockImplementation((_viewId, _version, start, count) =>
    Promise.resolve([
      entryAt(start),
      ...Array.from({ length: Math.min(1, count - 1) }, () => entryAt(start + 1)),
    ]),
  );
  const view = await library.openGallery(folderSpec('.'));
  return { api, library, view };
}

function cachedPages(library: ReturnType<typeof fixture>['library'], viewId: string): number[] {
  return library.queries
    .getQueryCache()
    .findAll({ queryKey: ['view', viewId, 'page'] })
    .map(({ queryKey }) => Number(queryKey[4]))
    .toSorted((left, right) => left - right);
}

test('evicts the oldest unobserved pages past MAX_KEPT_PAGES and forgets them from newestVersions', async () => {
  const extraPages = 10;
  const totalPages = MAX_KEPT_PAGES + extraPages;
  const { library, view } = await openLargeView(totalPages);

  for (let page = 0; page < totalPages; page += 1) {
    await view.entry(page * VIEW_PAGE);
  }

  expect(cachedPages(library, view.viewId)).toEqual(
    Array.from({ length: MAX_KEPT_PAGES }, (_value, index) => index + extraPages),
  );

  // Evicted pages are deleted from `newestVersions` too, so `peek` does not even check the cache.
  const getQueryData = vi.spyOn(library.queries, 'getQueryData');
  expect(view.peek(0)).toBeUndefined();
  expect(view.peek((extraPages - 1) * VIEW_PAGE)).toBeUndefined();
  expect(getQueryData).not.toHaveBeenCalled();

  // Recently read pages remain cached and peekable.
  expect(view.peek((totalPages - 1) * VIEW_PAGE)).toEqual(entryAt((totalPages - 1) * VIEW_PAGE));
  library.dispose();
});

test('never evicts actively observed pages and keeps recently revisited pages in LRU order', async () => {
  const totalPages = MAX_KEPT_PAGES + 5;
  const { library, view } = await openLargeView(totalPages);

  // Observe page 0 so it stays pinned while scrolling far past it.
  const observer = new QueryObserver(library.queries, view.pageQuery(0, 1));
  const unsubscribe = observer.subscribe(() => null);
  await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true), { interval: 1 });

  // Fill the unobserved budget with pages 1..MAX_KEPT_PAGES.
  for (let page = 1; page <= MAX_KEPT_PAGES; page += 1) {
    await view.entry(page * VIEW_PAGE);
  }

  // Revisit page 1 (already cached) so page 2 becomes the least recently used unobserved page.
  view.pageQuery(1, 1);

  // Read one more page: page 0 is observed and page 1 was touched, so page 2 is evicted.
  await view.entry((MAX_KEPT_PAGES + 1) * VIEW_PAGE);

  const kept = new Set(cachedPages(library, view.viewId));
  expect(kept.has(0)).toBe(true);
  expect(kept.has(1)).toBe(true);
  expect(kept.has(2)).toBe(false);
  expect(kept.has(MAX_KEPT_PAGES + 1)).toBe(true);
  // Observed page 0 plus MAX_KEPT_PAGES unobserved pages.
  expect(kept.size).toBe(MAX_KEPT_PAGES + 1);

  // Once page 0 is no longer observed, further scrolling can evict it too.
  unsubscribe();
  for (let page = MAX_KEPT_PAGES + 2; page < totalPages; page += 1) {
    await view.entry(page * VIEW_PAGE);
  }
  const afterUnsubscribe = new Set(cachedPages(library, view.viewId));
  expect(afterUnsubscribe.has(0)).toBe(false);
  expect(afterUnsubscribe.size).toBe(MAX_KEPT_PAGES);
  library.dispose();
});

test('drops unobserved page and index queries after VIEW_QUERY_GC_MS', async () => {
  vi.useFakeTimers();
  const { api, library, view } = await openLargeView(2);
  api.viewIndexOf.mockResolvedValue(0);

  await view.entry(0);
  await library.queries.fetchQuery(view.indexQuery('photo-0.jpg', 1));
  expect(library.queries.getQueryCache().findAll({ queryKey: ['view', view.viewId] })).toHaveLength(
    2,
  );

  await vi.advanceTimersByTimeAsync(VIEW_QUERY_GC_MS);

  expect(library.queries.getQueryCache().findAll({ queryKey: ['view', view.viewId] })).toHaveLength(
    0,
  );
  library.dispose();
});
