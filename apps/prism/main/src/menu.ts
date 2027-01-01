import { sessionOf } from '#photos/main/sessions';
import { resetThumbnailCache } from '#photos/main/thumbnail-directory';
import type { UpdateState } from '#updater';
import { type Command, keyFor, type Keymap, toAccelerator } from '@prism/keybindings';
import { COMMAND_CHANNEL, HIDDEN_CHANNELS } from '@prism/shared';
import { app, BrowserWindow, Menu, type MenuItemConstructorOptions } from 'electron';

const SEPARATOR = { type: 'separator' } as const;

/** What the menu bar shows, and what its items do. */
interface MenuOptions {
  keymap: Keymap;
  /** Opens the user's own keybindings, or Prism's defaults. */
  keybindings: { openOwn: () => void; openDefaults: () => void };
  updates: { state: UpdateState; check: () => void; install: () => void };
  backgroundWork: { paused: boolean; pause: (paused: boolean) => void };
  /** Whether the graphics card may render photos' edits. */
  graphicsCard: { isUsed: boolean; changeUse: (isUsed: boolean) => void };
  /** Whether hidden folders show. Left out, they don't. */
  hidden?: { unlocked: boolean };
}

/**
 * The menu bar, showing the keys `keymap` gives its commands. The renderer handles those keys
 * itself, where it knows what has focus, so the menu only shows them and sends clicks on.
 * It offers to check for an update, shows one being fetched, and once one has downloaded, offers
 * to restart into it. Its item to pause background work says whether it is paused, and the one for
 * the graphics card has a check mark while photos' edits may use it.
 */
export function createMenu({
  backgroundWork,
  graphicsCard,
  hidden,
  keybindings,
  keymap,
  updates,
}: MenuOptions) {
  function shortcut(name: Command) {
    const chord = keyFor(keymap, name);
    return chord ? toAccelerator(chord) : undefined;
  }
  /**
   * A menu item the renderer carries out. With `gesture`, the page may use web APIs that need
   * one, such as going full screen: a click in the native menu is no gesture to the page, so
   * an empty script run as one comes first.
   */
  function command(
    label: string,
    name: Command,
    { gesture = false } = {},
  ): MenuItemConstructorOptions {
    return {
      accelerator: shortcut(name),
      click: async (_item, window) => {
        if (!(window instanceof BrowserWindow)) {
          return;
        }
        if (gesture) {
          await window.webContents.executeJavaScript('', true);
        }
        window.webContents.send(COMMAND_CHANNEL, name);
      },
      label,
      registerAccelerator: false,
    };
  }
  const mac = process.platform === 'darwin';
  // macOS 14 and up show the badge as "1 Update" beside the item; other systems show none.
  const update: MenuItemConstructorOptions[] = [
    updates.state === 'ready'
      ? {
          badge: { count: 1, type: 'updates' },
          click: updates.install,
          id: 'install-update',
          label: 'Restart to Update',
        }
      : {
          click: updates.check,
          enabled: updates.state === 'idle',
          id: 'check-for-updates',
          label: {
            checking: 'Checking for Updates…',
            downloading: 'Downloading Update…',
            idle: 'Check for Updates',
          }[updates.state],
        },
  ];
  const template: MenuItemConstructorOptions[] = [
    // The `appMenu` role's items, with the update after About as Mac apps place it.
    ...(mac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              ...update,
              SEPARATOR,
              { role: 'services' },
              SEPARATOR,
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              SEPARATOR,
              { role: 'quit' },
            ],
          } satisfies MenuItemConstructorOptions,
        ]
      : []),
    {
      label: 'File',
      submenu: [
        { ...command('Open Folder…', 'openFolder'), id: 'open-folder' },
        SEPARATOR,
        // Renames what is selected where focus is, as its right-click menu would.
        command('Rename…', 'rename'),
        { ...command('Hide / Unhide Folder', 'toggleFolderHidden'), id: 'toggle-folder-hidden' },
        {
          label: 'Rating',
          submenu: [
            command('★', 'rate1'),
            command('★★', 'rate2'),
            command('★★★', 'rate3'),
            command('★★★★', 'rate4'),
            command('★★★★★', 'rate5'),
            SEPARATOR,
            command('No Rating', 'unrate'),
          ],
        },
        SEPARATOR,
        { click: keybindings.openOwn, id: 'keyboard-shortcuts', label: 'Keyboard Shortcuts…' },
        {
          click: keybindings.openDefaults,
          id: 'default-keyboard-shortcuts',
          label: 'Default Keyboard Shortcuts',
        },
        SEPARATOR,
        {
          // Handled here rather than in the window, as it pauses every library's work.
          accelerator: shortcut('pauseBackgroundWork'),
          click: () => backgroundWork.pause(!backgroundWork.paused),
          id: 'pause-background-work',
          label: backgroundWork.paused ? 'Resume Background Work' : 'Pause Background Work',
        },
        {
          checked: graphicsCard.isUsed,
          // Electron has moved the check mark by now.
          click: ({ checked }) => graphicsCard.changeUse(checked),
          id: 'use-graphics-card',
          label: 'Use Graphics Card for Photo Edits',
          type: 'checkbox',
        },
        {
          // For changes each launch's check misses, as it reads only folders whose times moved.
          click: (_item, window) => {
            if (window instanceof BrowserWindow) {
              sessionOf(window.webContents.id)
                ?.client?.call('readEveryFolder')
                .catch((error: unknown) =>
                  process.emitWarning(`Reading the library again failed: ${String(error)}`),
                );
            }
          },
          id: 'read-library-again',
          label: 'Read Library Again',
        },
        {
          click: (_item, window) => {
            if (window instanceof BrowserWindow) {
              resetThumbnailCache(window).catch((error: unknown) =>
                process.emitWarning(`Resetting the thumbnail cache failed: ${String(error)}`),
              );
            }
          },
          id: 'reset-thumbnail-cache',
          label: 'Reset Thumbnail Cache',
        },
        {
          // For edits the index cannot tell apart, by tools that keep a file's modified time.
          click: (_item, window) => {
            if (window instanceof BrowserWindow) {
              sessionOf(window.webContents.id)
                ?.client?.call('forgetDetails')
                .catch((error: unknown) =>
                  process.emitWarning(`Resetting photo details failed: ${String(error)}`),
                );
            }
          },
          id: 'reset-photo-index',
          label: 'Reset Photo Details',
        },
        SEPARATOR,
        ...(mac ? [] : [...update, SEPARATOR]),
        mac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        SEPARATOR,
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        SEPARATOR,
        command('Find', 'find'),
      ],
    },
    {
      label: 'View',
      submenu: [
        command('Refresh', 'refresh'),
        // The main process reloads the window, so this one key is the menu's own.
        { accelerator: shortcut('hardReload'), label: 'Hard Reload', role: 'forceReload' },
        SEPARATOR,
        { ...command('Switch View', 'toggleView'), id: 'toggle-view' },
        // Between the folder's own photos and videos and everything inside it.
        { ...command('Toggle Subfolders', 'toggleDepth'), id: 'toggle-depth' },
        SEPARATOR,
        {
          ...command(
            hidden?.unlocked ? 'Lock Hidden Folders' : 'Unlock Hidden Folders…',
            'toggleHiddenFolders',
          ),
          id: 'toggle-hidden-folders',
        },
        {
          click: (_item, window) => {
            if (window instanceof BrowserWindow) {
              window.webContents.send(HIDDEN_CHANNELS.openSettings);
            }
          },
          id: 'hidden-folders-settings',
          label: 'Hidden Folders Settings…',
        },
        SEPARATOR,
        command('Slideshow', 'slideshow'),
        command('Show on Frame TV…', 'showOnTV'),
        command('Show/Hide Info', 'info'),
        SEPARATOR,
        command('Play/Pause Video', 'playPause'),
        command('Skip Back 5 Seconds', 'seekBackward'),
        command('Skip Forward 5 Seconds', 'seekForward'),
        command('Mute/Unmute Video', 'mute'),
        SEPARATOR,
        // The photo or video on its own; the window keeps the platform's own shortcut.
        {
          ...command('Full Screen Preview', 'fullScreen', { gesture: true }),
          id: 'full-screen',
        },
        { role: 'togglefullscreen' },
        ...(app.isPackaged
          ? []
          : [
              SEPARATOR,
              { role: 'toggleDevTools' } as const,
              {
                // The catalog of the design system's tokens and components, for development.
                click: (_item, window) => {
                  if (window instanceof BrowserWindow) {
                    const page = new URL('/design-system', window.webContents.getURL());
                    window.webContents.loadURL(page.href);
                  }
                },
                label: 'Design System',
              } satisfies MenuItemConstructorOptions,
            ]),
      ],
    },
    {
      label: 'Go',
      submenu: [
        command('Back', 'back'),
        command('Forward', 'forward'),
        command('Enclosing Folder', 'up'),
      ],
    },
    { role: 'windowMenu' },
  ];
  return Menu.buildFromTemplate(template);
}
