import { prismHostFolderName } from '#app-folder';
import { setHostApplicationMenu } from '#app-menu';
import { resolveHostDirectories } from '#data-dir';
import { IdleAutoRestart } from '#idle-auto-restart';
import { readStartOnLogin, registerIpcHandlers } from '#ipc';
import { StatusIcon } from '#status-icon/status-icon';
import { HostSupervisor } from '#supervisor/host-supervisor';
import { syncMacLaunchAgentAfterUpdate } from '#supervisor/mac-service-sync';
import { createHostServiceController, isWindowsProcessElevated } from '#supervisor/service-control';
import { type HostAutoUpdater, startHostAutoUpdater } from '#updater';
import { SettingsWindowController } from '#window';
import type { UpdateState } from '@prism/host-ipc';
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

  let quitState: 'ready-to-quit' | 'running' | 'shutting-down' = 'running';
  let installingUpdate = false;
  let syncedLaunchAgentAfterUpdate = false;
  let updater: HostAutoUpdater | null = null;

  const openWindow = (): void => {
    if (quitState === 'running') {
      windowController.openOrFocus();
    }
  };
  const checkForUpdates = (): void => {
    updater?.checkForUpdates().catch(() => null);
  };
  const installUpdate = (): void => {
    updater?.requestInstall();
  };

  const statusIcon = new StatusIcon(supervisor.getState(), {
    onCheckForUpdates: checkForUpdates,
    onInstallUpdate: installUpdate,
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

  const idleAutoRestart = new IdleAutoRestart({
    canAutoRestartUnattended: () =>
      process.platform === 'win32' ? isWindowsProcessElevated() : true,
    initialState: supervisor.getState(),
    onTrigger: installUpdate,
  });

  const syncMenus = (updateState: UpdateState): void => {
    statusIcon.setUpdateState(updateState);
    setHostApplicationMenu({
      onCheckForUpdates: checkForUpdates,
      onInstallUpdate: installUpdate,
      updateState,
    });
    idleAutoRestart.setUpdateState(updateState);
  };
  syncMenus('idle');

  updater = startHostAutoUpdater({
    onDefer: () => {
      idleAutoRestart.defer();
    },
    onRequestInstall: () => {
      installingUpdate = true;
      app.quit();
    },
    onStateChange: syncMenus,
    windowController,
  });

  const unsubscribeSupervisor = supervisor.subscribe((state) => {
    statusIcon.update(state);
    idleAutoRestart.setHostState(state);
    if (
      !syncedLaunchAgentAfterUpdate &&
      quitState === 'running' &&
      state.connection.kind === 'connected' &&
      !state.startedByApp
    ) {
      syncedLaunchAgentAfterUpdate = true;
      syncMacLaunchAgentAfterUpdate({
        appVersion: app.getVersion(),
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        restartService: () => supervisor.restart(),
        runningHostVersion: state.connection.status.prismVersion,
        startedByApp: state.startedByApp,
      }).catch((error: unknown) => {
        process.stderr.write(`Prism Host LaunchAgent refresh failed: ${errorMessage(error)}\n`);
      });
    }
  });
  const unregisterIpc = registerIpcHandlers({ supervisor, windowController });

  app.on('second-instance', openWindow);
  app.on('activate', openWindow);

  app.on('before-quit', (event) => {
    if (quitState === 'ready-to-quit') {
      return;
    }
    // Wait for the host child (if managed by this app) to stop cleanly before letting Electron
    // finish quitting; then hand off via `app.quit()` or `quitAndInstall()` so `electron-updater`
    // can install a downloaded update on quit or restart.
    event.preventDefault();
    if (quitState === 'shutting-down') {
      return;
    }
    quitState = 'shutting-down';
    unsubscribeSupervisor();
    unregisterIpc();
    idleAutoRestart.dispose();
    updater?.dispose();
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
        quitState = 'ready-to-quit';
        if (installingUpdate && updater) {
          updater.runQuitAndInstall();
        } else {
          app.quit();
        }
      });
  });

  await supervisor.start();
}

startApp().catch((error: unknown) => {
  process.stderr.write(`Prism Host failed to start: ${errorMessage(error)}\n`);
  app.exit(1);
});
