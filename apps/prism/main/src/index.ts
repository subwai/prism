import { registerAppProtocol } from '#app-protocol';
import { installDevTools } from '#devtools';
import { registerFrameTVAPI } from '#frame-tv/ipc';
import { hiddenFolders, registerHiddenAPI } from '#hidden/ipc';
import { registerHandOverAPI, registerHostsAPI } from '#hosts';
import { openDefaultKeybindings, openKeybindings, startKeybindings } from '#keybindings';
import { createMenu } from '#menu';
import { registerPhotosAPI } from '#photos/main/ipc';
import {
  changeGraphicsCardUse,
  restoreGraphicsCardUse,
  usesGraphicsCard,
} from '#photos/main/remembered/graphics-card';
import {
  isBackgroundWorkPaused,
  onBackgroundWorkPaused,
  pauseBackgroundWork,
} from '#photos/main/sessions';
import { keepCachesTidy } from '#photos/main/stale-caches';
import { upkeepThumbnails } from '#photos/main/thumbnail-directory';
import { installUpdate, startAutoUpdater, type UpdateState } from '#updater';
import { registerAppearanceAPI } from '#window/appearance';
import { createWindow } from '#window/create-window';
import { registerFullScreenAPI } from '#window/full-screen';
import { registerMenuButtonAPI } from '#window/menu-button';
import { createKeymap, type Keymap } from '@prism/keybindings';
import { APP_NAME } from '@prism/shared';
import { app, BrowserWindow, Menu, powerMonitor, protocol } from 'electron';
import path from 'node:path';

const NO_WINDOWS = 0;

// A development build keeps its data in a folder of its own, which every checkout shares,
// rather than in the installed app's: Electron names the folder after the package, and on
// macOS and Windows `prism` and `Prism` are the same folder. Tests launch it with a profile of
// their own, which stays. It must be set before anything uses the folder.
if (
  !app.isPackaged &&
  !app.commandLine.hasSwitch('user-data-dir') &&
  !process.argv.some((argument) => argument.startsWith('--user-data-dir'))
) {
  app.setPath('userData', path.join(app.getPath('appData'), `${APP_NAME} Development`));
}

protocol.registerSchemesAsPrivileged([
  {
    privileges: { corsEnabled: true, secure: true, standard: true, supportFetchAPI: true },
    scheme: 'app',
  },
  {
    // Streaming lets videos play and seek before they have fully loaded.
    privileges: {
      corsEnabled: true,
      secure: true,
      standard: true,
      stream: true,
      supportFetchAPI: true,
    },
    scheme: 'media',
  },
]);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// Electron waits for entry-module evaluation before emitting ready.
async function startApplication(): Promise<void> {
  await app.whenReady();
  registerAppProtocol();
  registerAppearanceAPI();
  registerFrameTVAPI();
  registerFullScreenAPI();
  registerHandOverAPI(registerHostsAPI());
  registerHiddenAPI();
  registerMenuButtonAPI();
  registerPhotosAPI();
  powerMonitor.on('suspend', () => {
    hiddenFolders.lock().catch(() => null);
  });
  powerMonitor.on('lock-screen', () => {
    hiddenFolders.lock().catch(() => null);
  });
  keepCachesTidy();
  upkeepThumbnails();
  // Built again when the keybindings change, as an update is checked for and downloaded, and as
  // background work is paused or resumed.
  let keymap: Keymap | undefined;
  let updateState: UpdateState = 'idle';
  const checkForUpdates = startAutoUpdater((state) => {
    updateState = state;
    setMenu();
  });
  function setMenu() {
    if (!keymap) {
      return;
    }
    Menu.setApplicationMenu(
      createMenu({
        backgroundWork: { pause: pauseBackgroundWork, paused: isBackgroundWorkPaused() },
        graphicsCard: {
          changeUse: (isUsed) => changeGraphicsCardUse(isUsed).catch(() => null),
          isUsed: usesGraphicsCard(),
        },
        hidden: { unlocked: hiddenFolders.isUnlocked() },
        keybindings: {
          openDefaults: () => openDefaultKeybindings().catch(() => null),
          openOwn: () => openKeybindings().catch(() => null),
        },
        keymap,
        updates: { check: checkForUpdates, install: installUpdate, state: updateState },
      }),
    );
  }
  onBackgroundWorkPaused(() => setMenu());
  hiddenFolders.onChange((event) => {
    if (event.kind === 'lockChanged') {
      setMenu();
    }
  });
  // Before the first window, so no photo renders on a card the user turned off.
  await restoreGraphicsCardUse();
  await startKeybindings((state) => {
    keymap = createKeymap(process.platform, state.defaults, state.user);
    setMenu();
  });
  await installDevTools();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === NO_WINDOWS) {
      createWindow();
    }
  });
}

startApplication();
