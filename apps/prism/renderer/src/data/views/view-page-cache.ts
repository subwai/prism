import type { ViewPage } from '#data/views/gallery-view';
import type { Query, QueryClient } from '@tanstack/react-query';

/**
 * Unobserved pages kept per view, so scrolling across a large library stays bounded in memory
 * rather than holding hundreds of thousands of rows until TanStack Query's cache expires.
 */
export const MAX_KEPT_PAGES = 48;

/** How long TanStack Query keeps an unobserved page or index query before dropping it. */
export const VIEW_QUERY_GC_MS = 30_000;

/**
 * Tracks a view's cached page reads in least-recently-used order so unobserved pages past
 * `MAX_KEPT_PAGES` are evicted from the query cache, while actively observed and in-flight
 * pages stay put.
 */
export class ViewPageCache {
  /**
   * The version of each page's newest read, which shows while a newer one is read. Entries stay
   * in least-recently-used order so old unobserved pages can be evicted past `MAX_KEPT_PAGES`.
   */
  private readonly newestVersions = new Map<number, number>();

  constructor(
    private readonly queries: QueryClient,
    private readonly viewId: string,
  ) {}

  pageKey(page: number, version: number) {
    return ['view', this.viewId, 'page', version, page] as const;
  }

  /** The newest read of `page`, at any version. */
  lastRead(page: number): ViewPage | undefined {
    const version = this.newestVersions.get(page);
    return version === undefined
      ? undefined
      : this.queries.getQueryData<ViewPage>(this.pageKey(page, version));
  }

  /** Marks `page` as most recently used if it is already tracked. */
  touch(page: number): void {
    const version = this.newestVersions.get(page);
    if (version !== undefined) {
      this.newestVersions.delete(page);
      this.newestVersions.set(page, version);
    }
  }

  /** Records a completed read of `page` at `version` and trims excess unobserved pages. */
  record(page: number, version: number): void {
    const newest = Math.max(this.newestVersions.get(page) ?? -1, version);
    this.newestVersions.delete(page);
    this.newestVersions.set(page, newest);
    this.trimExcess(page);
  }

  /**
   * Lets go of pages read at older versions that nothing shows and a newer read of the same
   * page replaces, so a view that changes often keeps one read of each page.
   */
  forgetOlderVersions(): void {
    const cache = this.queries.getQueryCache();
    for (const query of cache.findAll({ queryKey: ['view', this.viewId, 'page'] })) {
      const { 3: version, 4: page } = query.queryKey;
      const newest = this.newestVersions.get(Number(page)) ?? -1;
      if (Number(version) < newest && query.getObserversCount() === 0) {
        cache.remove(query);
      }
    }
  }

  /** Clears all tracked page versions when the view closes. */
  clear(): void {
    this.newestVersions.clear();
  }

  /**
   * Drops the least recently used unobserved pages past `MAX_KEPT_PAGES` from the query cache
   * and `newestVersions`. Observed pages and pages still being read are never dropped.
   */
  private trimExcess(readingPage: number): void {
    if (this.newestVersions.size <= MAX_KEPT_PAGES) {
      return;
    }
    const cache = this.queries.getQueryCache();
    const queriesByPage = new Map<number, Query[]>();
    for (const query of cache.findAll({ queryKey: ['view', this.viewId, 'page'] })) {
      const page = Number(query.queryKey[4]);
      const list = queriesByPage.get(page);
      if (list) {
        list.push(query);
      } else {
        queriesByPage.set(page, [query]);
      }
    }
    const readingObserved =
      queriesByPage.get(readingPage)?.some((query) => query.getObserversCount() > 0) ?? false;
    // If the page finishing now has no observer, it will take one of the `MAX_KEPT_PAGES`
    // unobserved slots once `readPage` returns, so leave one fewer slot for older pages.
    const allowedUnobserved = readingObserved ? MAX_KEPT_PAGES : MAX_KEPT_PAGES - 1;
    const evictable: number[] = [];
    for (const page of this.newestVersions.keys()) {
      const pageQueries = queriesByPage.get(page);
      if (!pageQueries) {
        this.newestVersions.delete(page);
        continue;
      }
      if (page === readingPage) {
        continue;
      }
      const isActive = pageQueries.some(
        (query) => query.getObserversCount() > 0 || query.state.fetchStatus === 'fetching',
      );
      if (!isActive) {
        evictable.push(page);
      }
    }
    const excess = evictable.length - allowedUnobserved;
    for (let index = 0; index < excess; index += 1) {
      const page = evictable[index];
      if (page === undefined) {
        break;
      }
      for (const query of queriesByPage.get(page) ?? []) {
        cache.remove(query);
      }
      this.newestVersions.delete(page);
    }
  }
}
