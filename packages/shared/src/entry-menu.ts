import type { PhotoEntry } from '#photos';

/** The right-click menu actions the window carries out itself. The main process does the rest. */
export type EntryMenuAction = 'hide' | 'rename' | 'unhide';

/** Where in the window to open a menu, in CSS pixels from its top left corner. */
export interface MenuPosition {
  left: number;
  top: number;
}

/** How to show the right-click menu of an entry. */
export interface EntryMenuOptions {
  /** Whether the library takes no edits, which grays out Rename…. */
  isReadOnly: boolean;
  /** The entry's kind, so folder-only items like Hide Folder appear only on folders. */
  kind?: PhotoEntry['kind'];
  /** Where to open it, as from the keyboard; at the pointer if left out. */
  position?: MenuPosition;
}
