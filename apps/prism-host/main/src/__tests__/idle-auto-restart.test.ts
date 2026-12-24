import {
  IDLE_AUTO_RESTART_DELAY_MS,
  IdleAutoRestart,
  isHostIdleForUpdateRestart,
} from '#idle-auto-restart';
import { makeStatus } from '#supervisor/__tests__/status-fixture';
import type { HostAppState } from '@prism/host-ipc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function makeAppState(
  overrides: Partial<HostAppState> = {},
  statusOverrides: Parameters<typeof makeStatus>[0] = {},
): HostAppState {
  return {
    connection: {
      kind: 'connected',
      startedByApp: false,
      status: makeStatus(statusOverrides),
    },
    dataDir: '/tmp/prism-host',
    logs: [],
    startOnLogin: false,
    startedByApp: false,
    ...overrides,
  };
}

describe('isHostIdleForUpdateRestart', () => {
  const nowMs = 1_700_000_000_000;

  it('returns true when connected with zero clients, no active pairing window, and no snapshot build', () => {
    expect(isHostIdleForUpdateRestart(makeAppState(), nowMs)).toBe(true);
    expect(
      isHostIdleForUpdateRestart(
        makeAppState({
          connection: { kind: 'stopped', message: 'Stopped', startedByApp: false },
        }),
        nowMs,
      ),
    ).toBe(true);
  });

  it('returns false while starting, serving clients, building a snapshot, or pairing', () => {
    expect(
      isHostIdleForUpdateRestart(
        makeAppState({
          connection: { kind: 'starting', message: 'Starting…', startedByApp: false },
        }),
        nowMs,
      ),
    ).toBe(false);

    const base = makeStatus();
    expect(
      isHostIdleForUpdateRestart(
        makeAppState({}, { activity: { ...base.activity, connectedClients: 1 } }),
        nowMs,
      ),
    ).toBe(false);

    expect(
      isHostIdleForUpdateRestart(
        makeAppState({}, { activity: { ...base.activity, snapshotBuilding: true } }),
        nowMs,
      ),
    ).toBe(false);

    expect(
      isHostIdleForUpdateRestart(
        makeAppState(
          {},
          {
            pairingWindow: {
              code: 'ABCD-EFGH',
              expiresAtMs: nowMs + 60_000,
              maxAttempts: 5,
              role: 'member',
            },
          },
        ),
        nowMs,
      ),
    ).toBe(false);
  });
});

describe('IdleAutoRestart', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('restarts automatically after the grace period once an update is ready and no users are connected', async () => {
    const onTrigger = vi.fn();
    const watcher = new IdleAutoRestart({
      canAutoRestartUnattended: () => true,
      initialState: makeAppState(),
      onTrigger,
    });

    watcher.setUpdateState('downloading');
    await vi.advanceTimersByTimeAsync(IDLE_AUTO_RESTART_DELAY_MS * 2);
    expect(onTrigger).not.toHaveBeenCalled();

    watcher.setUpdateState('ready');
    await vi.advanceTimersByTimeAsync(IDLE_AUTO_RESTART_DELAY_MS - 1);
    expect(onTrigger).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(onTrigger).toHaveBeenCalledOnce();
    watcher.dispose();
  });

  it('waits while clients are connected and resets the countdown if a client reconnects mid-grace', async () => {
    const base = makeStatus();
    const busyState = makeAppState({}, { activity: { ...base.activity, connectedClients: 2 } });
    const idleState = makeAppState();
    const onTrigger = vi.fn();

    const watcher = new IdleAutoRestart({
      canAutoRestartUnattended: () => true,
      initialState: busyState,
      onTrigger,
    });
    watcher.setUpdateState('ready');

    await vi.advanceTimersByTimeAsync(IDLE_AUTO_RESTART_DELAY_MS * 5);
    expect(onTrigger).not.toHaveBeenCalled();

    // Clients disconnect -> starts countdown.
    watcher.setHostState(idleState);
    await vi.advanceTimersByTimeAsync(IDLE_AUTO_RESTART_DELAY_MS / 2);

    // Client reconnects mid-grace -> cancels countdown.
    watcher.setHostState(busyState);
    await vi.advanceTimersByTimeAsync(IDLE_AUTO_RESTART_DELAY_MS * 2);
    expect(onTrigger).not.toHaveBeenCalled();

    // Clients disconnect again -> full fresh grace period before restarting.
    watcher.setHostState(idleState);
    await vi.advanceTimersByTimeAsync(IDLE_AUTO_RESTART_DELAY_MS - 1);
    expect(onTrigger).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onTrigger).toHaveBeenCalledOnce();
    watcher.dispose();
  });

  it('does not auto-restart once the user defers (Later) or when unattended elevation is unavailable', async () => {
    const onTrigger = vi.fn();
    const deferred = new IdleAutoRestart({
      canAutoRestartUnattended: () => true,
      initialState: makeAppState(),
      onTrigger,
    });
    deferred.setUpdateState('ready');
    await vi.advanceTimersByTimeAsync(IDLE_AUTO_RESTART_DELAY_MS / 2);
    deferred.defer();
    await vi.advanceTimersByTimeAsync(IDLE_AUTO_RESTART_DELAY_MS * 2);
    expect(onTrigger).not.toHaveBeenCalled();
    deferred.dispose();

    const blocked = new IdleAutoRestart({
      canAutoRestartUnattended: () => Promise.resolve(false),
      initialState: makeAppState(),
      onTrigger,
    });
    blocked.setUpdateState('ready');
    await vi.advanceTimersByTimeAsync(IDLE_AUTO_RESTART_DELAY_MS * 2);
    expect(onTrigger).not.toHaveBeenCalled();
    blocked.dispose();
  });
});
