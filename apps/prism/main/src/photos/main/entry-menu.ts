import type { EntryMenuAction, EntryMenuOptions } from '@prism/shared';
import {
  type BrowserWindow,
  clipboard,
  Menu,
  type MenuItemConstructorOptions,
  shell,
} from 'electron';

// What each platform's file manager calls showing a file where it is.
const REVEAL_LABELS: Partial<Record<NodeJS.Platform, string>> = {
  darwin: 'Reveal in Finder',
  win32: 'Reveal in File Explorer',
};

/** The entry a right-click menu is for; see each kind. */
export type MenuEntry =
  /** In a folder library: on this computer's disk or a share, so it can be revealed and copied. */
  | { kind: 'on-disk'; locate: () => Promise<string> }
  /** In a library on a host: on another machine, so the menu offers only what goes as a note. */
  | { kind: 'on-host' };

/** The items that act on a file on this computer: reveal it, and copy its path. */
function itemsOnDisk(locate: () => Promise<string>): MenuItemConstructorOptions[] {
  return [
    {
      click: () => {
        // A file deleted while the menu was open has nothing left to reveal.
        locate()
          .then((file) => shell.showItemInFolder(file))
          .catch(() => null);
      },
      label: REVEAL_LABELS[process.platform] ?? 'Open Containing Folder',
    },
    {
      click: () => {
        locate()
          .then((file) => clipboard.writeText(file))
          .catch(() => null);
      },
      label: 'Copy Path',
    },
  ];
}

/**
 * What the right-click menu of an entry holds. The library's own folder is renamed by opening its
 * parent instead, so `canRename` is false for it and leaves Rename… out; a read-only library grays
 * it out.
 */
export function entryMenuItems(
  { canRename, entry, isReadOnly }: { canRename: boolean; entry: MenuEntry; isReadOnly: boolean },
  onRename: () => void,
): MenuItemConstructorOptions[] {
  const rename: MenuItemConstructorOptions[] = canRename
    ? [{ click: onRename, enabled: !isReadOnly, label: 'Rename…' }]
    : [];
  const rest = entry.kind === 'on-disk' ? itemsOnDisk(entry.locate) : [];
  const separator: MenuItemConstructorOptions[] =
    rename.length > 0 && rest.length > 0 ? [{ type: 'separator' }] : [];
  return [...rename, ...separator, ...rest];
}

/**
 * Opens the right-click menu for a photo, video or folder. For one on disk, `locate` finds it when
 * an item is chosen, so the menu opens without waiting on the photo worker. Resolves when the menu
 * closes, with the action left to the window, if one was chosen, and at once with `null` when it
 * has no items.
 */
export function popUpEntryMenu(
  window: BrowserWindow,
  options: EntryMenuOptions & { canRename: boolean; entry: MenuEntry },
): Promise<EntryMenuAction | null> {
  const { position } = options;
  const chosen = Promise.withResolvers<EntryMenuAction | null>();
  const items = entryMenuItems(options, () => chosen.resolve('rename'));
  if (items.length === 0) {
    return Promise.resolve(null);
  }
  Menu.buildFromTemplate(items).popup({
    // The menu can report closing before the chosen item's click runs, so wait a turn.
    callback: () => setImmediate(() => chosen.resolve(null)),
    window,
    // oxlint-disable-next-line id-length -- Electron's menus take x and y.
    ...(position && { x: Math.round(position.left), y: Math.round(position.top) }),
  });
  return chosen.promise;
}
