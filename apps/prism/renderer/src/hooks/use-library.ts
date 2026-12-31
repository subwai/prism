import { type PendingEdits, shownEntry } from '#data/edits/pending-edits';
import type { LibrarySession } from '#data/session/library-session';
import { type FolderTrail, type KnownFolders, trailIn } from '#data/tree/trails';
import {
  cachedThumbnailURL,
  type FolderCover,
  type PhotoEntry,
  type ThumbnailResult,
} from '@prism/shared';
import { createContext, useContext, useSyncExternalStore } from 'react';

export const LibraryContext = createContext<LibrarySession | null>(null);
export function useLibrary() {
  const library = useContext(LibraryContext);
  if (!library) {
    throw new Error('A photo library is required');
  }
  return library;
}

/** Where `entry`'s thumbnail is if it is cached, which changes as a refresh reads them again. */
export function useCachedThumbnail(entry: PhotoEntry | FolderCover) {
  const library = useLibrary();
  const { media } = library;
  const generation = useSyncExternalStore(media.subscribe, media.getGeneration);
  return cachedThumbnailURL(library.root.session, entry, generation);
}

/**
 * The worker's result for the entry's thumbnail, sent since the entry was on screen or this
 * hook read it. A tile shows it when its cached thumbnail is missing. `undefined` until sent, and
 * for a thumbnail that shows other edits than the photo has now.
 */
export function useThumbnailResult(entry: PhotoEntry | FolderCover): ThumbnailResult | undefined {
  const { media } = useLibrary();
  const result = useSyncExternalStore(
    (listener) => media.subscribeThumbnail(entry.id, listener),
    () => media.thumbnailResult(entry.id),
  );
  const showsOtherEdits =
    result?.status === 'ready' &&
    (result.adjustmentsHash ?? null) !== (entry.adjustmentsHash ?? null);
  return showsOtherEdits ? undefined : result;
}

/** The library's pending edits, which every place showing an entry lays over it. */
export function usePendingEdits(): PendingEdits {
  const { edits } = useLibrary();
  return useSyncExternalStore(edits.subscribe, edits.getSnapshot);
}

/**
 * The library's folders as the window knows them, for `trailIn` and `folderAt`: the catalog's
 * tree, read again when the worker reports changes, and the edits made in this window.
 */
export function useKnownFolders({ tree, edits }: LibrarySession): KnownFolders {
  return {
    edits: useSyncExternalStore(edits.subscribe, edits.getSnapshot),
    tree: useSyncExternalStore(tree.subscribe, tree.getSnapshot),
  };
}

/**
 * `trail`, which a route loader read once, as the window shows it now: a folder in it being
 * renamed shows its new name at once, and its old one again if the rename fails.
 */
export function useShownTrail(trail: FolderTrail): FolderTrail {
  const library = useLibrary();
  const known = useKnownFolders(library);
  return trailIn(library.root, known, trail.at(-1)?.id ?? library.root.id) ?? trail;
}

/** `entry` as the window shows it, with the edits under way and the renames done here. */
export function useShownEntry(entry: PhotoEntry): PhotoEntry {
  return shownEntry(usePendingEdits(), entry);
}
