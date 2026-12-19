import type { ViewMode } from '#data/entries';
import type { ViewDepth } from '@prism/shared';

/** What is known about a view that has nothing to show. */
export interface EmptyView {
  mode: ViewMode;
  depth: ViewDepth;
  /** Whether the view's folder is still being read. */
  isLoading: boolean;
  /** Whether the share or host is offline, so no read can go on until it is back. */
  isOffline: boolean;
  /** Whether the library is served by a Prism Host rather than a local/SMB folder. */
  isHost?: boolean;
  /** Whether the catalog has read the whole folder, so what it lists is final. */
  isFolderRead: boolean;
  /** Whether the folder holds folders, according to the catalog. */
  hasSubfolders: boolean;
  isSearching: boolean;
  isFiltered: boolean;
}

/** What an empty view says. */
export interface EmptyViewMessage {
  title: string;
  description: string;
  /** Whether to offer to include the subfolders, where the folder's photos are. */
  offersSubfolders: boolean;
}

/**
 * What a view with nothing to show says. While the share is offline nothing is being looked
 * for, so the view says what the catalog knows rather than that photos are on their way.
 */
export function emptyViewMessage(view: EmptyView): EmptyViewMessage {
  if (view.isLoading && !view.isOffline) {
    return message('Looking around…', 'Photos will appear as they are found.');
  }
  if (view.isOffline && !view.isFolderRead) {
    return view.isHost
      ? message(
          'Host offline',
          'Prism has not synced this folder yet. It will once the host is back.',
        )
      : message(
          'Share offline',
          'Prism has not read this folder yet. It will once the share is back.',
        );
  }
  if (view.isSearching) {
    return message('No matches', 'Try a different search.');
  }
  if (view.isFiltered) {
    return message('No matches', 'No photos here match the filters.');
  }
  // The filmstrip and the reader show only photos, so a folder that holds only folders looks
  // empty there, unless the view includes its subfolders.
  if (view.mode !== 'grid' && view.depth === 'direct' && view.hasSubfolders) {
    return {
      description: 'Its photos are in the folders inside it.',
      offersSubfolders: true,
      title: 'No photos in this folder itself',
    };
  }
  return message('A quiet corner', 'No photos or folders to show here.');
}

function message(title: string, description: string): EmptyViewMessage {
  return { description, offersSubfolders: false, title };
}
