import type { SettingsWindowController } from '#window';
import { HOST_APP_CHANNELS, type UpdateNotice, type UpdateState } from '@prism/host-ipc';
import { errorMessage, HOUR_MS } from '@prism/shared';
import { app, ipcMain } from 'electron';
import electronUpdater, { type AppUpdater } from 'electron-updater';

/** How often a long-running menu bar / tray Prism Host checks for updates in the background. */
export const BACKGROUND_CHECK_INTERVAL_MS = 6 * HOUR_MS;

/** How long a manual update-check notice stays queued for a window opening right after the check. */
export const ACTIVE_NOTICE_TTL_MS = 5000;

/** Subset of `electron-updater`'s `AppUpdater` used by Prism Host, injectable for unit tests. */
export interface AutoUpdaterClient {
  checkForUpdates: () => Promise<{
    isUpdateAvailable: boolean;
    updateInfo: { version: string };
  } | null>;
  on: Pick<AppUpdater, 'on'>['on'];
  quitAndInstall: (isSilent?: boolean, isForceRunAfter?: boolean) => void;
}

/** Controller returned by `createHostAutoUpdater` for menus, IPC, and shutdown. */
export interface HostAutoUpdater {
  /** Runs an explicit user-requested update check and reports what it found to the window. */
  checkForUpdates: () => Promise<void>;
  /** Stops periodic background checks when the app quits. */
  dispose: () => void;
  /** Returns and consumes a recent manual-check notice if one is still fresh. */
  consumeActiveNotice: () => UpdateNotice | null;
  /** Current update lifecycle state. */
  getState: () => UpdateState;
  /** Requests installing a downloaded update; returns true if one was ready. */
  requestInstall: () => boolean;
  /** Hands off to `electron-updater` once the main process has finished shutting down. */
  runQuitAndInstall: () => void;
}

/** Dependencies for `createHostAutoUpdater`, injectable for unit tests. */
export interface CreateHostAutoUpdaterOptions {
  /** Human-readable app name shown in notices. */
  appName: string;
  /** Current installed app version string. */
  appVersion: string;
  /** Periodic background check interval in milliseconds. */
  checkIntervalMs?: number;
  /** Whether this build is packaged (unpackaged dev builds skip real update checks). */
  isPackaged: boolean;
  /** Wall-clock helper for expiring queued notices. */
  now?: () => number;
  /**
   * Called whenever a manual update check produces a notice for the window.
   * Return `true` if a mounted window already received it, or `false` to keep it queued until
   * the window opens and calls `consumeActiveNotice()`.
   */
  onNotice: (notice: UpdateNotice) => boolean;
  /** Called once a downloaded update is ready to install. */
  onReady: () => void;
  /** Called when the user asks to install a ready update so the app can shut down cleanly first. */
  onRequestInstall: () => void;
  /** Called whenever the update state changes so menus can refresh. */
  onStateChange: (state: UpdateState) => void;
  /** Target platform (`'win32'` uses silent NSIS install + relaunch). */
  platform?: NodeJS.Platform;
  /** Error logger for background updater failures. */
  reportError?: (error: unknown) => void;
  /** Underlying `electron-updater` instance. */
  updater: AutoUpdaterClient;
}

/**
 * Coordinates startup, periodic, and user-initiated update checks for Prism Host, tracking state
 * for menus and queuing the most recent check notice briefly so an opening window never misses it.
 */
export function createHostAutoUpdater(options: CreateHostAutoUpdaterOptions): HostAutoUpdater {
  const now = options.now ?? Date.now;
  const platform = options.platform ?? process.platform;
  const checkIntervalMs = options.checkIntervalMs ?? BACKGROUND_CHECK_INTERVAL_MS;
  const reportError =
    options.reportError ??
    ((error: unknown) => {
      process.stderr.write(`Prism Host auto-update failed: ${String(error)}\n`);
    });

  let state: UpdateState = 'idle';
  let activeNotice: { expiresAtMs: number; notice: UpdateNotice } | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  function setState(next: UpdateState): void {
    if (state === next) {
      return;
    }
    state = next;
    options.onStateChange(next);
  }

  function emitNotice(notice: UpdateNotice): void {
    const delivered = options.onNotice(notice);
    activeNotice = delivered ? null : { expiresAtMs: now() + ACTIVE_NOTICE_TTL_MS, notice };
  }

  function consumeActiveNotice(): UpdateNotice | null {
    if (!activeNotice) {
      return null;
    }
    const { expiresAtMs, notice } = activeNotice;
    activeNotice = null;
    return now() <= expiresAtMs ? notice : null;
  }

  if (options.isPackaged) {
    options.updater.on('checking-for-update', () => setState('checking'));
    options.updater.on('update-available', () => setState('downloading'));
    options.updater.on('update-not-available', () => setState('idle'));
    options.updater.on('update-downloaded', () => {
      setState('ready');
      options.onReady();
    });
    options.updater.on('error', (error) => {
      reportError(error);
      if (state !== 'ready') {
        setState('idle');
      }
    });

    // Check on startup without showing a toast unless an update finishes downloading.
    options.updater.checkForUpdates().catch(() => null);

    // Prism Host stays open in the menu bar / tray for days, so check again periodically while idle.
    timer = setInterval(() => {
      if (state === 'idle') {
        options.updater.checkForUpdates().catch(() => null);
      }
    }, checkIntervalMs);
  }

  async function checkForUpdates(): Promise<void> {
    if (!options.isPackaged) {
      emitNotice({ message: 'Development builds don’t check for updates.', warning: false });
      return;
    }
    try {
      const result = await options.updater.checkForUpdates();
      emitNotice({
        message: result?.isUpdateAvailable
          ? `Downloading ${options.appName} ${result.updateInfo.version}. Restart to update once it’s ready.`
          : `You’re up to date: ${options.appName} ${options.appVersion} is the newest version.`,
        warning: false,
      });
    } catch (error) {
      emitNotice({
        message: `Couldn’t check for updates: ${errorMessage(error)}`,
        warning: true,
      });
    }
  }

  function requestInstall(): boolean {
    if (state !== 'ready') {
      return false;
    }
    options.onRequestInstall();
    return true;
  }

  function runQuitAndInstall(): void {
    if (platform === 'win32') {
      // On Windows, run our custom NSIS installer silently and ask it to relaunch Prism Host.
      options.updater.quitAndInstall(true, true);
      return;
    }
    options.updater.quitAndInstall();
  }

  function dispose(): void {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  }

  return {
    checkForUpdates,
    consumeActiveNotice,
    dispose,
    getState: () => state,
    requestInstall,
    runQuitAndInstall,
  };
}

/**
 * Starts `electron-updater` for the packaged Prism Host desktop app, registers its renderer IPC
 * handlers, and wires notices and ready events to the settings window.
 */
export function startHostAutoUpdater(options: {
  onDefer?: () => void;
  onRequestInstall: () => void;
  onStateChange: (state: UpdateState) => void;
  windowController: SettingsWindowController;
}): HostAutoUpdater {
  const { onDefer, onRequestInstall, onStateChange, windowController } = options;
  // The updater package is CommonJS; use its default export from this ESM entry.
  const { autoUpdater } = electronUpdater;

  const controller = createHostAutoUpdater({
    appName: 'Prism Host',
    appVersion: app.getVersion(),
    isPackaged: app.isPackaged,
    onNotice: (notice) => {
      const existing = windowController.window;
      if (existing && !existing.webContents.isLoading()) {
        existing.webContents.send(HOST_APP_CHANNELS.updateNotice, notice);
        existing.show();
        existing.focus();
        return true;
      }
      // Open (or focus a still-loading) settings window so a manual check from the menu bar / tray
      // shows its toast once mounted via `getUpdateNotice`.
      windowController.openOrFocus();
      return false;
    },
    onReady: () => {
      windowController.window?.webContents.send(HOST_APP_CHANNELS.updateReady);
    },
    onRequestInstall,
    onStateChange,
    updater: autoUpdater,
  });

  ipcMain.handle(HOST_APP_CHANNELS.isUpdateReady, () => controller.getState() === 'ready');
  ipcMain.handle(HOST_APP_CHANNELS.getUpdateNotice, () => controller.consumeActiveNotice());
  ipcMain.handle(HOST_APP_CHANNELS.deferUpdate, () => {
    onDefer?.();
  });
  ipcMain.handle(HOST_APP_CHANNELS.installUpdate, () => {
    controller.requestInstall();
  });

  return controller;
}
