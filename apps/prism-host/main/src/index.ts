import { prismHostFolderName } from '#app-folder';
import { resolveHostDirectories } from '#data-dir';
import { HostSupervisor } from '#host-supervisor';
import { readStartOnLogin, registerHostTrayIpc } from '#ipc';
import { createHostServiceController } from '#service-control';
import { HostTrayIcon } from '#tray';
import { SettingsWindowController } from '#window';
import { errorMessage } from '@prism/shared';
import { app } from 'electron';
import path from 'node:path';

// Electron's own files, such as Chromium's caches, go in Prism Host's folder too. A run from a
// checkout has no app name, so Electron would otherwise use a folder named `Electron`, which
// every such app shares: one app's open cache there made Chromium fail with "Access is denied".
// It must be set before anything uses the folder, the single-instance lock included.
app.setPath('userData', path.join(app.getPath('appData'), prismHostFolderName()));

// Keep tray icon alive after the user closes the settings window.
app.on('window-all-closed', () => {
  // Intentionally empty: quitting happens explicitly via the tray menu.
});

async function startTrayApp(): Promise<void> {
  if (!app.requestSingleInstanceLock()) {
    // Exit at once rather than quit: a normal quit still starts Chromium, whose GPU cache then
    // collides with the tray that is already running.
    app.exit(0);
    return;
  }

  await app.whenReady();
  if (process.platform === 'darwin') {
    app.dock?.hide();
  }

  const directories = resolveHostDirectories();
  const serviceController = directories.isExplicitDataDir ? null : createHostServiceController();
  const windowController = new SettingsWindowController();
  const supervisor = new HostSupervisor({
    controlDir: directories.controlDir,
    dataDir: directories.dataDir,
    initialStartOnLogin: readStartOnLogin(),
    serviceController,
  });

  let quitting = false;
  const tray = new HostTrayIcon(supervisor.getState(), {
    onOpenWindow: () => {
      windowController.openOrFocus();
    },
    onQuit: () => {
      app.quit();
    },
    onRestartHost: () => {
      supervisor.restart().catch(() => null);
    },
    onStartHost: () => {
      supervisor.start().catch(() => null);
    },
    onStopHost: () => {
      supervisor.stop().catch(() => null);
    },
  });

  const unsubscribeTray = supervisor.subscribe((state) => {
    tray.update(state);
  });
  const unregisterIpc = registerHostTrayIpc({ supervisor, windowController });

  app.on('second-instance', () => {
    windowController.openOrFocus();
  });
  app.on('activate', () => {
    windowController.openOrFocus();
  });

  app.on('before-quit', (event) => {
    if (quitting) {
      return;
    }
    quitting = true;
    event.preventDefault();
    unsubscribeTray();
    unregisterIpc();
    tray.destroy();
    windowController.close();
    supervisor
      .disposeForQuit()
      .catch((error: unknown) => {
        process.stderr.write(`Prism Host tray shutdown error: ${errorMessage(error)}\n`);
      })
      .finally(() => {
        app.exit(0);
      });
  });

  await supervisor.start();
}

startTrayApp().catch((error: unknown) => {
  process.stderr.write(`Prism Host tray failed to start: ${errorMessage(error)}\n`);
  app.exit(1);
});
