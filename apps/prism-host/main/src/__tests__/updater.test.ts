import {
  ACTIVE_NOTICE_TTL_MS,
  type AutoUpdaterClient,
  BACKGROUND_CHECK_INTERVAL_MS,
  createHostAutoUpdater,
} from '#updater';
import type { UpdateNotice, UpdateState } from '@prism/host-ipc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class FakeAutoUpdater implements AutoUpdaterClient {
  readonly listeners = new Map<string, Set<(...args: never[]) => void>>();
  readonly checkForUpdates = vi.fn<AutoUpdaterClient['checkForUpdates']>(() =>
    Promise.resolve({ isUpdateAvailable: false, updateInfo: { version: '0.21.0' } }),
  );
  readonly quitAndInstall = vi.fn<AutoUpdaterClient['quitAndInstall']>();

  on: AutoUpdaterClient['on'] = (event, listener) => {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener as (...args: never[]) => void);
    return this as unknown as ReturnType<AutoUpdaterClient['on']>;
  };

  emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) {
      (listener as (...values: unknown[]) => void)(...args);
    }
  }
}

describe('Prism Host auto-updater', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('skips background checks in development and tells the user on manual checks', async () => {
    const fake = new FakeAutoUpdater();
    const notices: UpdateNotice[] = [];
    const controller = createHostAutoUpdater({
      appName: 'Prism Host',
      appVersion: '0.21.0',
      isPackaged: false,
      onNotice: (notice) => {
        notices.push(notice);
        return false;
      },
      onReady: vi.fn(),
      onRequestInstall: vi.fn(),
      onStateChange: vi.fn(),
      updater: fake,
    });

    expect(fake.checkForUpdates).not.toHaveBeenCalled();
    vi.advanceTimersByTime(BACKGROUND_CHECK_INTERVAL_MS * 2);
    expect(fake.checkForUpdates).not.toHaveBeenCalled();

    await controller.checkForUpdates();
    expect(notices).toEqual([
      { message: 'Development builds don’t check for updates.', warning: false },
    ]);
    // Queued for a newly-opening window until consumed once.
    expect(controller.consumeActiveNotice()).toEqual(notices[0]);
    expect(controller.consumeActiveNotice()).toBeNull();
    controller.dispose();
  });

  it('checks on startup, periodically while idle, tracks states, and installs on Windows and macOS', async () => {
    const fake = new FakeAutoUpdater();
    const states: UpdateState[] = [];
    const notices: UpdateNotice[] = [];
    const onReady = vi.fn();
    const onRequestInstall = vi.fn();
    const reportError = vi.fn();

    const controller = createHostAutoUpdater({
      appName: 'Prism Host',
      appVersion: '0.21.0',
      isPackaged: true,
      onNotice: (notice) => {
        notices.push(notice);
        return true;
      },
      onReady,
      onRequestInstall,
      onStateChange: (state) => states.push(state),
      platform: 'win32',
      reportError,
      updater: fake,
    });

    expect(fake.checkForUpdates).toHaveBeenCalledTimes(1);

    // Periodic check fires after 6 hours while idle.
    vi.advanceTimersByTime(BACKGROUND_CHECK_INTERVAL_MS);
    expect(fake.checkForUpdates).toHaveBeenCalledTimes(2);

    // Lifecycle transitions.
    fake.emit('checking-for-update');
    fake.emit('update-available');
    // Periodic timer skips checks while already downloading.
    vi.advanceTimersByTime(BACKGROUND_CHECK_INTERVAL_MS);
    expect(fake.checkForUpdates).toHaveBeenCalledTimes(2);

    fake.emit('update-downloaded');
    expect(states).toEqual(['checking', 'downloading', 'ready']);
    expect(onReady).toHaveBeenCalledOnce();

    // Errors after download do not clear ready state.
    fake.emit('error', new Error('transient'));
    expect(reportError).toHaveBeenCalledOnce();
    expect(controller.getState()).toBe('ready');

    // Manual check reports downloaded/available/error notices.
    fake.checkForUpdates.mockResolvedValueOnce({
      isUpdateAvailable: true,
      updateInfo: { version: '0.22.0' },
    });
    await controller.checkForUpdates();
    expect(notices.at(-1)).toEqual({
      message: 'Downloading Prism Host 0.22.0. Restart to update once it’s ready.',
      warning: false,
    });
    // Delivered directly to an already-open window, so nothing stays queued.
    expect(controller.consumeActiveNotice()).toBeNull();

    fake.checkForUpdates.mockRejectedValueOnce(new Error('offline'));
    await controller.checkForUpdates();
    expect(notices.at(-1)).toEqual({
      message: 'Couldn’t check for updates: offline',
      warning: true,
    });

    expect(controller.requestInstall()).toBe(true);
    expect(onRequestInstall).toHaveBeenCalledOnce();

    controller.runQuitAndInstall();
    expect(fake.quitAndInstall).toHaveBeenCalledWith(true, true);

    controller.dispose();
  });

  it('expires queued notices after ACTIVE_NOTICE_TTL_MS and uses macOS quitAndInstall()', async () => {
    const fake = new FakeAutoUpdater();
    let clock = 1000;
    const controller = createHostAutoUpdater({
      appName: 'Prism Host',
      appVersion: '0.21.0',
      isPackaged: true,
      now: () => clock,
      onNotice: () => false,
      onReady: vi.fn(),
      onRequestInstall: vi.fn(),
      onStateChange: vi.fn(),
      platform: 'darwin',
      updater: fake,
    });

    expect(controller.requestInstall()).toBe(false);

    await controller.checkForUpdates();
    clock += ACTIVE_NOTICE_TTL_MS + 1;
    expect(controller.consumeActiveNotice()).toBeNull();

    fake.emit('update-downloaded');
    controller.runQuitAndInstall();
    expect(fake.quitAndInstall).toHaveBeenCalledWith();

    controller.dispose();
  });
});
