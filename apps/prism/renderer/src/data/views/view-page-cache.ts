import type { QueryClient } from '@tanstack/react-query';

/** Unobserved pages kept per view so scrolling a huge library stays bounded in memory. */
export const MAX_KEPT_PAGES = 48;

/** How long TanStack Query keeps an unobserved page or index query before dropping it. */
export const VIEW_QUERY_GC_MS = 30_000;

/**
 * Lets go of pages read at older versions that nothing shows and a newer read of the same page
 * replaces, so a view that changes often keeps one read of each page.
 */
export function forgetOldViewPages(
  queries: QueryClient,
  viewId: string,
  newestVersions: ReadonlyMap<number, number>,
): void {
  const cache = queries.getQueryCache();
  for (const query of cache.findAll({ queryKey: ['view', viewId, 'page'] })) {
    const { 3: version, 4: page } = query.queryKey;
    const newest = newestVersions.get(Number(page)) ?? -1;
    if (Number(version) < newest && query.getObserversCount() === 0) {
      cache.remove(query);
    }
  }
}

/**
 * Drops the oldest unobserved, idle pages past `MAX_KEPT_PAGES` from the query cache and
 * `newestVersions` (kept in LRU order). Observed and in-flight pages are never dropped.
 */
export function trimKeptViewPages(
  queries: QueryClient,
  viewId: string,
  newestVersions: Map<number, number>,
  readingPage: number,
): void {
  if (newestVersions.size <= MAX_KEPT_PAGES) {
    return;
  }
  const cache = queries.getQueryCache();
  const queryOf = (page: number, version: number) =>
    cache.find({ exact: true, queryKey: ['view', viewId, 'page', version, page] });
  const readingObserved =
    (queryOf(readingPage, newestVersions.get(readingPage) ?? -1)?.getObserversCount() ?? 0) > 0;
  // An unobserved read finishing now will claim one slot once `readPage` returns.
  const allowed = readingObserved ? MAX_KEPT_PAGES : MAX_KEPT_PAGES - 1;
  const evictable: [number, NonNullable<ReturnType<typeof queryOf>>][] = [];
  for (const [page, version] of newestVersions) {
    const query = queryOf(page, version);
    if (!query) {
      newestVersions.delete(page);
    } else if (
      page !== readingPage &&
      query.getObserversCount() === 0 &&
      query.state.fetchStatus !== 'fetching'
    ) {
      evictable.push([page, query]);
    }
  }
  for (const [page, query] of evictable.slice(0, Math.max(0, evictable.length - allowed))) {
    cache.remove(query);
    newestVersions.delete(page);
  }
}
