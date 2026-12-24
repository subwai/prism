import type { PhotoEntry } from '#photos';
import { RATING_FILTERS } from '#ratings';
import { isSiteCount, SITE_COUNT_MINIMUMS, SITE_COUNTS } from '#site-counts';

/**
 * The orders a view can sort by. A view sorts by name unless asked otherwise. The sorts by what a
 * site counted of a file put the files without that count last, whichever the direction.
 */
export const SORT_ORDERS = [
  'name',
  'taken',
  'modified',
  'created',
  'size',
  ...SITE_COUNTS,
] as const;
export type SortOrder = (typeof SORT_ORDERS)[number];

/** The ways to view a folder, in the order the View menu's switch steps through them. */
export const VIEW_MODES = ['grid', 'filmstrip', 'reader'] as const;
export type ViewMode = (typeof VIEW_MODES)[number];

/**
 * How deep a view looks into its folder: `direct` for what is in the folder itself, `deep` for
 * every photo and video inside it, however deep. A view is direct unless asked otherwise.
 */
export const VIEW_DEPTHS = ['direct', 'deep'] as const;
export type ViewDepth = (typeof VIEW_DEPTHS)[number];

/** How folders were last viewed, which the next folder to open is viewed with. */
export interface ViewPreferences {
  mode: ViewMode;
  depth: ViewDepth;
  sort: SortOrder;
  descending: boolean;
}

/**
 * Which kinds of entries a view includes: `all` for folders, photos and videos; `media` for
 * photos and videos; `images` for photos only.
 */
export const VIEW_ENTRY_KINDS = ['all', 'media', 'images'] as const;
export type ViewEntryKinds = (typeof VIEW_ENTRY_KINDS)[number];

/**
 * The fields a view can be filtered by, each with its own search parameter in the URL: whether
 * entries are photos or videos, their ratings, details from photos' EXIF data, and the least of
 * each count a site gave a file.
 */
export const FILTER_FIELDS = ['format', 'rating', 'camera', 'lens', 'tag', ...SITE_COUNTS] as const;
export type FilterField = (typeof FILTER_FIELDS)[number];

/**
 * A view's filter: for each field, the values that let an entry through. An entry with any one
 * of them passes. A field with no values chosen lets every entry through. A rating's values are
 * `RATING_FILTERS`, such as `min3` for three stars or more, and a site count's are its
 * `SITE_COUNT_MINIMUMS`, such as `10000` for at least 10,000 views.
 */
export type PhotoFilter = Record<FilterField, string[]>;

/**
 * The values a filter of `field` offers, for the fields that offer a fixed set: a rating's
 * `RATING_FILTERS` and a site count's minimums. The others take any value, such as a camera's
 * name.
 */
export function offeredFilterValues(field: FilterField): readonly string[] | undefined {
  if (field === 'rating') {
    return RATING_FILTERS;
  }
  return isSiteCount(field) ? SITE_COUNT_MINIMUMS[field] : undefined;
}

export function emptyFilter(): PhotoFilter {
  return {
    approval: [],
    camera: [],
    format: [],
    lens: [],
    likes: [],
    likesPerView: [],
    rating: [],
    tag: [],
    views: [],
  };
}

/**
 * The fields that come from photos' EXIF data, which must be read before a view can filter by
 * them. Photos keep their ratings and site counts in their files, so those are read along with
 * the rest.
 */
export const EXIF_FIELDS = [
  'camera',
  'lens',
  'tag',
  'rating',
  ...SITE_COUNTS,
] as const satisfies FilterField[];

/** Whether `filter` uses any field that only photos' EXIF data provides. */
export function needsExif(filter: PhotoFilter): boolean {
  return EXIF_FIELDS.some((field) => filter[field].length > 0);
}

/** The label of each format a view can be filtered to, by entry kind. */
export const FORMAT_LABELS: Partial<Record<PhotoEntry['kind'], string>> = {
  image: 'Photo',
  video: 'Video',
};

/**
 * A value to filter by, and how many entries have it. For a rating, it is how many entries the
 * rating filter lets through.
 */
export interface FilterChoice {
  value: string;
  count: number;
}

/**
 * What a view shows: the entries of a folder, or with `recursive`, everything inside it, sorted
 * and filtered by a search and filters. `show` says which kinds of entries: all of them for the
 * grid of a folder's own entries, photos and videos for a deep grid and the filmstrip, and
 * photos for the reader. A view never changes what it shows; the window opens another view
 * instead.
 */
export interface ViewSpec {
  directoryId: string;
  recursive: boolean;
  show: ViewEntryKinds;
  sort: SortOrder;
  descending: boolean;
  /** Matches entries whose names, or photos' tags, contain it, ignoring case. */
  search: string;
  filter: PhotoFilter;
  /**
   * Whether the search field is open. Its suggestions need photos' details, so they are read soon.
   */
  suggesting: boolean;
}

/**
 * A view as it is now. Each `version` has one fixed order, so rows read from the same version
 * always fit together. Changes to the library, such as more of it being read, make a new version.
 */
export interface ViewState {
  viewId: string;
  version: number;
  /** How many entries it shows. */
  count: number;
  /** Whether it is still reading the folders it shows. */
  loading: boolean;
  /** How many of its photos have not had their details read yet. */
  unread: number;
  /** Files in its folders that no view shows, because the app cannot show their formats. */
  unsupported: number;
  /** How many entries could not be read. `viewErrors` lists them. */
  errorCount: number;
  /** Why the view's folder could not be read at all. */
  error: string | null;
}

/** The values a view's photos have for each filter field. */
export interface ViewFacets {
  fields: Record<FilterField, FilterChoice[]>;
  /** How many photos have not had their details read yet, so their values are missing. */
  unread: number;
}

/**
 * Whether a view's sort order or filters need photos' EXIF details. If so, the worker reads
 * them at full speed, and the status bar says how many are left to read.
 */
export function needsDetails({ sort, filter }: Pick<ViewSpec, 'sort' | 'filter'>): boolean {
  return sort === 'taken' || isSiteCount(sort) || needsExif(filter);
}

/**
 * Whether photos' details can change what the view shows or its order: a sort by date taken,
 * filters by what photos' files say, and a search, which matches their tags. Details reach
 * every other view only as its count of photos still to read, and as its rows.
 */
export function readsDetails(spec: Pick<ViewSpec, 'sort' | 'filter' | 'search'>): boolean {
  return needsDetails(spec) || spec.search.trim() !== '';
}

/**
 * Whether a view shows folders and everything inside them, which only a view for planning a move
 * to the Trash does. Such a plan lists conflicts: photos that are rated but don't match the
 * filter. To find them, it needs every photo's details read, whatever the view is filtered by.
 */
export function isTrashPlanView({
  recursive,
  show,
}: Pick<ViewSpec, 'recursive' | 'show'>): boolean {
  return recursive && show === 'all';
}

/**
 * The most characters a view's search may hold. The main process turns down a longer one, so the
 * window cuts what the URL holds to it, as a long paste could hold more.
 */
export const MAX_SEARCH_LENGTH = 1024;
/** The most values a view's filter may choose of one field. */
export const MAX_FILTER_VALUES = 256;

/** The most rows one `viewRows` call returns. */
export const MAX_VIEW_ROWS = 1024;
