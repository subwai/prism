import { resolveHostDirectories } from '#main/data-dir';
import { HostSupervisor } from '#main/host-supervisor';
import { readStartOnLogin, registerHostTrayIpc } from '#main/ipc';
import { createHostServiceController } from '#main/service-control';
import { HostTrayIcon } from '#main/tray';
import { SettingsWindowController } from '#main/window';
import { errorMessage } from '@prism/shared';
import { app } from 'electron';

// Keep tray icon alive after the user closes the settings window.
app.on('window-all-closed', () => {
  // Intentionally empty: quitting happens explicitly via the tray menu.
});

async function startTrayApp(): Promise<void> {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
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
