import { prismHostFolderName } from '#app-folder';
import { resolveHostDirectories } from '#data-dir';
import { readStartOnLogin, registerIpcHandlers } from '#ipc';
import { StatusIcon } from '#status-icon/status-icon';
import { HostSupervisor } from '#supervisor/host-supervisor';
import { createHostServiceController } from '#supervisor/service-control';
import { SettingsWindowController } from '#window';
import { errorMessage } from '@prism/shared';
import { app } from 'electron';
import path from 'node:path';

// Electron's own files, such as Chromium's caches, go in Prism Host's folder too. A run from a
// checkout has no app name, so Electron would otherwise use a folder named `Electron`, which
// every such app shares: one app's open cache there made Chromium fail with "Access is denied".
// It must be set before anything uses the folder, the single-instance lock included.
app.setPath('userData', path.join(app.getPath('appData'), prismHostFolderName()));

// Keep the status icon alive after the user closes the settings window.
app.on('window-all-closed', () => {
  // Intentionally empty: quitting happens explicitly via the status icon's menu.
});

async function startApp(): Promise<void> {
  if (!app.requestSingleInstanceLock()) {
    // Exit at once rather than quit: a normal quit still starts Chromium, whose GPU cache then
    // collides with the copy that is already running.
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
  const openWindow = (): void => {
    if (!quitting) {
      windowController.openOrFocus();
    }
  };
  const statusIcon = new StatusIcon(supervisor.getState(), {
    onOpenWindow: openWindow,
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

  const unsubscribeStatusIcon = supervisor.subscribe((state) => {
    statusIcon.update(state);
  });
  const unregisterIpc = registerIpcHandlers({ supervisor, windowController });

  app.on('second-instance', openWindow);
  app.on('activate', openWindow);

  app.on('before-quit', (event) => {
    // Always wait for the host to stop, even if asked to quit again: `app.exit` below ends the app.
    event.preventDefault();
    if (quitting) {
      return;
    }
    quitting = true;
    unsubscribeStatusIcon();
    unregisterIpc();
    statusIcon.showQuitting();
    windowController.close();
    supervisor
      .disposeForQuit()
      .catch((error: unknown) => {
        process.stderr.write(`Prism Host shutdown error: ${errorMessage(error)}\n`);
      })
      .finally(() => {
        // Last, so the other menu bar icons move over once, as the app goes.
        statusIcon.destroy();
        app.exit(0);
      });
  });

  await supervisor.start();
}

startApp().catch((error: unknown) => {
  process.stderr.write(`Prism Host failed to start: ${errorMessage(error)}\n`);
  app.exit(1);
});
