import { shownEntry } from '#data/edits/pending-edits';
import { followRenames } from '#data/edits/renames';
import { type GalleryView, pagesOf, VIEW_PAGE } from '#data/views/gallery-view';
import { usePendingEdits } from '#hooks/use-library';
import type { PhotoEntry, ViewState } from '@prism/shared';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useState, useSyncExternalStore } from 'react';

/** The view's state as the worker last sent it: how many entries, and whether it is reading. */
export function useViewState(view: GalleryView): ViewState {
  return useSyncExternalStore(view.subscribe, view.getSnapshot);
}

function stopIgnoring() {
  // Nothing was subscribed to.
}

/** Subscribes to nothing, for a view not open yet. */
function ignoreChanges() {
  return stopIgnoring;
}

/** The version of `view` the worker last sent, for a view that may not be open yet. */
export function useViewVersion(view: GalleryView | null): number {
  return useSyncExternalStore(
    view?.subscribe ?? ignoreChanges,
    () => view?.getSnapshot().version ?? 0,
  );
}

/**
 * The view's entries from `start` up to `end`, as far as they have been read: the pages they
 * are on are read while this shows them. An entry not read yet is `undefined`; one read at an
 * older version shows until its page is read again. Each shows the window's edits of it.
 */
export function useViewEntries(
  view: GalleryView,
  start: number,
  end: number,
): (index: number) => PhotoEntry | undefined {
  // React Compiler would reuse the last render's queries, and TanStack Query keeps a placeholder
  // for as long as its query is the same. A page read again after a rating would then not show
  // until the view's next version was read, and the new stars would go out for a moment.
  'use no memo';
  const { count, version } = useViewState(view);
  const pages = pagesOf(start, Math.min(end, count));
  const results = useQueries({ queries: pages.map((page) => view.pageQuery(page, version)) });
  const edits = usePendingEdits();
  const first = pages[0] ?? 0;
  return (index) => {
    const entry = results[Math.floor(index / VIEW_PAGE) - first]?.data?.rows[index % VIEW_PAGE];
    return entry && shownEntry(edits, entry);
  };
}

/**
 * Where `entryId` is in the view, or -1 while that is not known or it is not there. As the
 * view changes, the place it had shows until its new one is known.
 */
export function useViewIndex(view: GalleryView, entryId: string | null): number {
  return useViewPosition(view, entryId).index;
}

/** Where `entryId` is, as `useViewIndex` has it, and whether the view is known not to have it. */
function useViewPosition(view: GalleryView, entryId: string | null) {
  const { version } = useViewState(view);
  const { data, isPlaceholderData } = useQuery({
    ...view.indexQuery(entryId, version),
    placeholderData: (previous, query) => (query?.queryKey[4] === entryId ? previous : undefined),
  });
  const index = entryId === null ? -1 : (data ?? -1);
  return { index, missing: entryId !== null && data === -1 && !isPlaceholderData };
}

/**
 * The entry `entryId` in the view, and where it is: `undefined` until both are known. It is
 * `missing` once the view, as of its latest version, is known not to have it.
 */
export function useViewEntry(view: GalleryView, entryId: string | null) {
  const { index, missing } = useViewPosition(view, entryId);
  const entryAt = useViewEntries(view, index, index + 1);
  const { renames } = usePendingEdits();
  const isRequestedEntry = (entry: PhotoEntry | undefined) =>
    entry !== undefined &&
    entryId !== null &&
    (entry.id === entryId || entry.id === followRenames(renames, entryId));
  // As a new version comes in, its page can be read before the entry's new place is known, so
  // the old place holds another entry for a moment; the entry last found shows until then.
  const found = index === -1 ? undefined : entryAt(index);
  const [last, setLast] = useState(found);
  if (isRequestedEntry(found) && found !== last) {
    setLast(found);
  }
  let entry: PhotoEntry | undefined;
  if (isRequestedEntry(found)) {
    entry = found;
  } else if (isRequestedEntry(last)) {
    entry = last;
  }
  return { entry, index, missing };
}
