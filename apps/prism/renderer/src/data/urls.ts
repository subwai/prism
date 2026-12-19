import type { SortOrder, ViewMode } from '#data/entries';
import { photoFilter, SUGGESTING } from '#data/filters';
import {
  emptyFilter,
  MAX_SEARCH_LENGTH,
  SORT_ORDERS,
  type ViewDepth,
  type ViewEntryKinds,
  type ViewSpec,
} from '@prism/shared';

/**
 * The view of a folder in `mode`. It keeps how deep the current view looks and how it sorts,
 * from `search`, and leaves behind what belonged to the folder it leaves: its search, preview
 * and slideshow.
 */
export function folderURL(mode: ViewMode, directoryId: string, search = '') {
  const params = new URLSearchParams(search);
  params.set('folder', directoryId);
  for (const name of ['q', SUGGESTING, 'preview', 'cover', 'slideshow', 'trash']) {
    params.delete(name);
  }
  return `/library/${mode}?${params}`;
}

/**
 * What the URL has the view search for. A longer search than the main process takes, as pasting
 * a photo's whole details gives, is cut to its first `MAX_SEARCH_LENGTH` characters rather than
 * failing the view.
 */
export function searchText(params: URLSearchParams): string {
  return (params.get('q') ?? '').slice(0, MAX_SEARCH_LENGTH);
}

function isSortOrder(value: string | null): value is SortOrder {
  return SORT_ORDERS.some((order) => order === value);
}

/** How the URL has the view sorted, by name unless it says otherwise. */
export function sortOrder(params: URLSearchParams): SortOrder {
  const value = params.get('sort');
  return isSortOrder(value) ? value : 'name';
}

/**
 * How deep the URL has the view look into its folder: at what is in it, unless it says to take
 * in everything inside it, however deep.
 */
export function viewDepth(params: URLSearchParams): ViewDepth {
  return params.get('depth') === 'deep' ? 'deep' : 'direct';
}

/**
 * Which entries a view shows, by its mode and depth: the filmstrip photos and videos, and the
 * reader photos. The grid shows folders too, but not in a deep view: everything inside is
 * already there, so a folder's tile would only lead to some of it again.
 */
const ENTRY_KINDS: Record<ViewMode, Record<ViewDepth, ViewEntryKinds>> = {
  filmstrip: { deep: 'media', direct: 'media' },
  grid: { deep: 'media', direct: 'all' },
  reader: { deep: 'images', direct: 'images' },
};

/**
 * What the view of `directoryId` in `mode` shows, as the URL's depth, search, sort and filters
 * say.
 */
export function viewSpec(params: URLSearchParams, mode: ViewMode, directoryId: string): ViewSpec {
  const depth = viewDepth(params);
  return {
    descending: params.get('order') === 'desc',
    directoryId,
    filter: photoFilter(params),
    recursive: depth === 'deep',
    search: searchText(params),
    show: ENTRY_KINDS[mode][depth],
    sort: sortOrder(params),
    suggesting: params.has(SUGGESTING),
  };
}

/** A folder's own entries by name, as its preview shows them. */
export function folderSpec(directoryId: string): ViewSpec {
  return {
    descending: false,
    directoryId,
    filter: emptyFilter(),
    recursive: false,
    search: '',
    show: 'all',
    sort: 'name',
    suggesting: false,
  };
}

/** The photos and videos of what `spec` shows, as a photo preview browses them. */
export function mediaOf(spec: ViewSpec): ViewSpec {
  return { ...spec, show: spec.show === 'all' ? 'media' : spec.show };
}
