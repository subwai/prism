import type { UpdateState } from '@prism/host-ipc';
import { app, Menu, type MenuItemConstructorOptions } from 'electron';

const SEPARATOR = { type: 'separator' } as const;

/** Builds the macOS application menu item for checking or installing Prism Host updates. */
export function buildUpdateMenuItem(options: {
  onCheckForUpdates: () => void;
  onInstallUpdate: () => void;
  platform?: NodeJS.Platform;
  updateState: UpdateState;
}): MenuItemConstructorOptions {
  const { onCheckForUpdates, onInstallUpdate, updateState } = options;
  const mac = (options.platform ?? process.platform) === 'darwin';
  if (updateState === 'ready') {
    return {
      // macOS 14 and up show the badge as "1 Update" beside the item; other systems show none.
      ...(mac ? { badge: { count: 1, type: 'updates' as const } } : {}),
      click: onInstallUpdate,
      id: 'install-update',
      label: 'Restart to Update',
    };
  }
  return {
    click: onCheckForUpdates,
    enabled: updateState === 'idle',
    id: 'check-for-updates',
    label: {
      checking: 'Checking for Updates…',
      downloading: 'Downloading Update…',
      idle: 'Check for Updates',
    }[updateState],
  };
}

/** Builds the macOS menu bar template shown while the Prism Host settings window is active. */
export function buildHostAppMenuTemplate(options: {
  appName?: string;
  onCheckForUpdates: () => void;
  onInstallUpdate: () => void;
  updateState: UpdateState;
}): MenuItemConstructorOptions[] {
  return [
    {
      label: options.appName ?? app.name,
      submenu: [
        { role: 'about' },
        buildUpdateMenuItem({
          onCheckForUpdates: options.onCheckForUpdates,
          onInstallUpdate: options.onInstallUpdate,
          platform: 'darwin',
          updateState: options.updateState,
        }),
        SEPARATOR,
        { role: 'services' },
        SEPARATOR,
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        SEPARATOR,
        { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    { role: 'windowMenu' },
  ];
}

/** Sets the macOS application menu so the top menu bar stays in sync with the updater state. */
export function setHostApplicationMenu(options: {
  onCheckForUpdates: () => void;
  onInstallUpdate: () => void;
  updateState: UpdateState;
}): void {
  if (process.platform !== 'darwin') {
    return;
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate(buildHostAppMenuTemplate(options)));
}
