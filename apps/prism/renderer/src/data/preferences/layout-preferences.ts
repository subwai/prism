import { COVER_SIZE, READER_FITS, type ReaderFit, THUMBNAIL_SIZE } from '#data/entries';
import { createStoredPreferences, isNumber } from '#data/preferences/stored-preferences';
import { useSyncExternalStore } from 'react';

function isReaderFit(value: unknown): value is ReaderFit {
  return typeof value === 'string' && READER_FITS.includes(value as ReaderFit);
}

/**
 * The sizes and reader fit set in the window, which stay as set while moving between folders,
 * and across reloads and launches.
 */
export interface LayoutPreferences {
  /** The grid's thumbnail size. */
  thumbnailSize: number;
  /** The filmstrip's thumbnail size, set by dragging its edge. */
  filmstripSize: number;
  /** How the reader sizes pages against the window. */
  readerFit: ReaderFit;
  /** How large the folder tree shows folders' covers. */
  coverSize: number;
  /** How wide the sidebar is; until it is resized, the theme's width. */
  sidebarWidth: number | undefined;
}

const store = createStoredPreferences<LayoutPreferences>(
  'layout-preferences',
  {
    coverSize: COVER_SIZE.default,
    filmstripSize: THUMBNAIL_SIZE.filmstrip,
    readerFit: 'screen',
    sidebarWidth: undefined,
    thumbnailSize: THUMBNAIL_SIZE.grid,
  },
  {
    coverSize: isNumber,
    filmstripSize: isNumber,
    readerFit: isReaderFit,
    sidebarWidth: isNumber,
    thumbnailSize: isNumber,
  },
);

/** One of the layout's sizes, and a function that sets and saves it. */
export function useLayoutPreference<Key extends keyof LayoutPreferences>(key: Key) {
  const value = useSyncExternalStore(
    store.subscribe,
    () => store.current()[key],
    // The build renders the shell without local storage.
    () => store.defaults[key],
  );
  return [value, (next: LayoutPreferences[Key]) => store.set({ [key]: next })] as const;
}
