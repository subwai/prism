import type { HostControlClient } from '#control/control-client';
import {
  type ControlStreamHandle,
  HostSupervisor,
  type ManagedHostProcess,
} from '#supervisor/host-supervisor';
import type {
  ControlFileInfo,
  HostControlEvent,
  HostControlStatus,
  HostLogEntry,
} from '@prism/host-service/control';
import { IDLE_ACTIVITY } from '@prism/shared';
import { describe, expect, it, vi } from 'vitest';

const noopSleep = (): Promise<void> => Promise.resolve();

export function makeStatus(overrides: Partial<HostControlStatus> = {}): HostControlStatus {
  return {
    activity: {
      ...IDLE_ACTIVITY,
      connectedClients: 0,
      packedThumbnails: null,
      snapshotBuilding: false,
      updatedMs: 1_700_000_000_000,
    },
    address: { host: '::', port: 8443 },
    devices: [
      {
        deviceId: 'owner-1',
        lastSeenMs: 1_700_000_000_000,
        name: 'Studio Mac',
        pairedAtMs: 1_700_000_000_000,
        publicKeyFingerprint: 'sha256:owner',
        revokedAtMs: null,
        role: 'owner',
      },
    ],
    diskSpace: { freeBytes: 500_000_000_000, totalBytes: 1_000_000_000_000 },
    fingerprint: 'sha256:host',
    hostId: 'host-1',
    isKeepingAwake: false,
    lanAddresses: ['192.168.1.25'],
    libraryId: 'lib-1',
    libraryOnline: true,
    libraryRootPath: String.raw`D:\Photos`,
    name: 'Home NAS',
    pairingWindow: null,
    pid: 4242,
    prismVersion: '0.20.5',
    publicAddress: null,
    remoteReachability: { kind: 'disabled' },
    restartRequired: false,
    role: 'primary',
    settings: {
      announce: true,
      keepAwake: 'active',
      makeAllThumbnails: false,
      name: 'Home NAS',
      port: 8443,
      remoteAccess: false,
    },
    startedAtMs: 1_700_000_000_000,
    storedThumbnails: { bytes: 1_200_000_000, count: 48_000 },
    ...overrides,
  };
}

function makeFakeChild(pid = 9001) {
  let exitCode: number | null = null;
  let stderr = '';
  const listeners = new Set<(code: number | null, signal: NodeJS.Signals | null) => void>();

  const child: ManagedHostProcess = {
    get exitCode() {
      return exitCode;
    },
    kill: () => true,
    lastStderr: () => stderr,
    onExit: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    pid,
  };

  return {
    child,
    emitExit: (code: number | null, signal: NodeJS.Signals | null = null) => {
      exitCode = code;
      for (const listener of listeners) {
        listener(code, signal);
      }
    },
    setStderr: (text: string) => {
      stderr = text;
    },
  };
}

describe('HostSupervisor', () => {
  it('attaches to an existing external host and leaves it running on disposeForQuit', async () => {
    const controlInfo: ControlFileInfo = {
      pid: 4242,
      port: 49_001,
      startedAtMs: 1000,
      token: 'a'.repeat(64),
    };
    const initialLog: HostLogEntry = {
      category: 'server',
      id: 1,
      level: 'info',
      message: 'Host started',
      timeMs: 1000,
    };

    const requestShutdown = vi.fn().mockResolvedValue({ shuttingDown: true });
    let pushEvent: ((event: HostControlEvent) => void) | undefined;
    const stopStream = vi.fn();
    const spawnHost = vi.fn();

    const supervisor = new HostSupervisor({
      createClient: () =>
        ({
          connection: controlInfo,
          getLogs: vi.fn().mockResolvedValue([initialLog]),
          getStatus: vi.fn().mockResolvedValue(makeStatus({ pid: 4242 })),
          requestShutdown,
        }) as unknown as HostControlClient,
      createEventStream: (opts): ControlStreamHandle => {
        pushEvent = opts.onEvent;
        return { start: vi.fn(), stop: stopStream };
      },
      dataDir: '/tmp/host-data',
      readControl: () => controlInfo,
      sleep: noopSleep,
      spawnHost,
    });

    await supervisor.start();
    expect(spawnHost).not.toHaveBeenCalled();
    expect(supervisor.getState().startedByApp).toBe(false);
    expect(supervisor.getState().connection.kind).toBe('connected');
    expect(supervisor.getState().logs).toHaveLength(1);

    pushEvent?.({
      entry: { category: 'auth', id: 2, level: 'info', message: 'Paired device', timeMs: 2000 },
      kind: 'log',
    });
    expect(supervisor.getState().logs.map((entry) => entry.id)).toEqual([1, 2]);

    supervisor.clearLogsView();
    expect(supervisor.getState().logs).toEqual([]);
    pushEvent?.({
      entry: { category: 'auth', id: 3, level: 'warn', message: 'Fresh log', timeMs: 3000 },
      kind: 'log',
    });
    expect(supervisor.getState().logs.map((entry) => entry.id)).toEqual([3]);

    // Quitting the app must NOT shut down an externally managed service.
    await supervisor.disposeForQuit();
    expect(stopStream).toHaveBeenCalled();
    expect(requestShutdown).not.toHaveBeenCalled();
  });

  it('spawns a managed host when none is running, restarts it, and shuts it down on quit', async () => {
    let activeControl: ControlFileInfo | null = null;
    const spawnedChildren: ReturnType<typeof makeFakeChild>[] = [];
    const requestShutdown = vi.fn(() => {
      const current = spawnedChildren.at(-1);
      activeControl = null;
      current?.emitExit(0);
      return Promise.resolve({ shuttingDown: true as const });
    });

    let nextPid = 9001;
    let nextStartedAt = 2000;
    const supervisor = new HostSupervisor({
      createClient: (connection) =>
        ({
          connection,
          getLogs: vi.fn().mockResolvedValue([]),
          getStatus: vi.fn().mockResolvedValue(makeStatus({ pid: connection.pid })),
          requestShutdown,
        }) as unknown as HostControlClient,
      createEventStream: () => ({ start: vi.fn(), stop: vi.fn() }),
      dataDir: '/tmp/managed-host',
      hostEntryPath: '/fake/out/host-service/index.js',
      pollIntervalMs: 1,
      readControl: () => activeControl,
      sleep: noopSleep,
      spawnHost: () => {
        const fake = makeFakeChild(nextPid);
        nextPid += 1;
        spawnedChildren.push(fake);
        activeControl = {
          pid: fake.child.pid ?? 9001,
          port: 49_100,
          startedAtMs: nextStartedAt,
          token: 'b'.repeat(64),
        };
        nextStartedAt += 1000;
        return fake.child;
      },
    });

    await supervisor.start();
    expect(spawnedChildren).toHaveLength(1);
    expect(supervisor.getState().startedByApp).toBe(true);
    expect(supervisor.getState().connection.kind).toBe('connected');

    await supervisor.restart();
    expect(requestShutdown).toHaveBeenCalledTimes(1);
    expect(spawnedChildren).toHaveLength(2);
    expect(supervisor.getState().startedByApp).toBe(true);

    await supervisor.disposeForQuit();
    expect(requestShutdown).toHaveBeenCalledTimes(2);
  });

  it('transitions to error when a managed host crashes unexpectedly', async () => {
    const fake = makeFakeChild(9500);
    const activeControl: ControlFileInfo = {
      pid: 9500,
      port: 49_200,
      startedAtMs: 5000,
      token: 'c'.repeat(64),
    };

    let spawned = false;
    const supervisor = new HostSupervisor({
      createClient: (connection) =>
        ({
          connection,
          getLogs: vi.fn().mockResolvedValue([]),
          getStatus: vi.fn().mockResolvedValue(makeStatus({ pid: 9500 })),
        }) as unknown as HostControlClient,
      createEventStream: () => ({ start: vi.fn(), stop: vi.fn() }),
      dataDir: '/tmp/crash-host',
      hostEntryPath: '/fake/out/host-service/index.js',
      readControl: () => (spawned && fake.child.exitCode === null ? activeControl : null),
      sleep: noopSleep,
      spawnHost: () => {
        spawned = true;
        return fake.child;
      },
    });

    await supervisor.start();
    expect(supervisor.getState().connection.kind).toBe('connected');

    fake.setStderr('EADDRINUSE: port 8443 already in use');
    fake.emitExit(1);

    const state = supervisor.getState();
    expect(state.connection.kind).toBe('error');
    if (state.connection.kind === 'error') {
      expect(state.connection.message).toContain('EADDRINUSE');
    }
  });
});
