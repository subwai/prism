import type { HostControlClient } from '#control/control-client';
import { HostSupervisor } from '#supervisor/host-supervisor';
import type { HostServiceController } from '#supervisor/service-control';
import type { ControlFileInfo, HostControlStatus } from '@prism/host-service/control';
import { IDLE_ACTIVITY } from '@prism/shared';
import { describe, expect, it, vi } from 'vitest';

const noopSleep = (): Promise<void> => Promise.resolve();

function makeStatus(overrides: Partial<HostControlStatus> = {}): HostControlStatus {
  return {
    activity: {
      ...IDLE_ACTIVITY,
      connectedClients: 0,
      packedThumbnails: null,
      snapshotBuilding: false,
      updatedMs: 1_700_000_000_000,
    },
    address: { host: '::', port: 8443 },
    devices: [],
    diskSpace: null,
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

function makeServiceController(
  overrides: Partial<HostServiceController> = {},
): HostServiceController {
  return {
    restartService: vi.fn(() => Promise.resolve()),
    service: {
      kind: 'windows-service',
      serviceExePath: String.raw`C:\Program Files\Prism Host\PrismHostService.exe`,
      serviceName: 'PrismHost',
    },
    startService: vi.fn(() => Promise.resolve()),
    stopService: vi.fn(() => Promise.resolve()),
    ...overrides,
  };
}

describe('HostSupervisor with installed OS service and separated controlDir', () => {
  it('controls the OS service on start/stop/restart without spawning a duplicate child process', async () => {
    let activeControl: ControlFileInfo | null = null;
    let nextStartedAt = 1000;
    const readDirs: string[] = [];

    const serviceController = makeServiceController({
      restartService: vi.fn(() => {
        nextStartedAt += 1000;
        activeControl = {
          pid: 5002,
          port: 49_302,
          startedAtMs: nextStartedAt,
          token: 'd'.repeat(64),
        };
        return Promise.resolve();
      }),
      startService: vi.fn(() => {
        activeControl = {
          pid: 5001,
          port: 49_301,
          startedAtMs: nextStartedAt,
          token: 'c'.repeat(64),
        };
        return Promise.resolve();
      }),
      stopService: vi.fn(() => {
        activeControl = null;
        return Promise.resolve();
      }),
    });
    const spawnHost = vi.fn();

    const supervisor = new HostSupervisor({
      controlDir: String.raw`C:\ProgramData\Prism Host\control`,
      createClient: (connection) =>
        ({
          connection,
          getLogs: vi.fn().mockResolvedValue([]),
          getStatus: vi.fn().mockResolvedValue(makeStatus({ pid: connection.pid })),
          requestShutdown: vi.fn(),
        }) as unknown as HostControlClient,
      createEventStream: () => ({ start: vi.fn(), stop: vi.fn() }),
      dataDir: String.raw`C:\ProgramData\Prism Host\data`,
      pollIntervalMs: 1,
      readControl: (dir) => {
        readDirs.push(dir);
        return activeControl;
      },
      serviceController,
      sleep: noopSleep,
      spawnHost,
    });

    await supervisor.start();
    expect(serviceController.startService).toHaveBeenCalledTimes(1);
    expect(spawnHost).not.toHaveBeenCalled();
    expect(supervisor.getState().startedByApp).toBe(false);
    expect(supervisor.getState().connection.kind).toBe('connected');
    expect(readDirs.every((dir) => dir === String.raw`C:\ProgramData\Prism Host\control`)).toBe(
      true,
    );

    await supervisor.restart();
    expect(serviceController.restartService).toHaveBeenCalledTimes(1);
    expect(spawnHost).not.toHaveBeenCalled();
    const restartedState = supervisor.getState();
    expect(restartedState.connection.kind).toBe('connected');
    if (restartedState.connection.kind === 'connected') {
      expect(restartedState.connection.status.pid).toBe(5002);
    }

    await supervisor.stop();
    expect(serviceController.stopService).toHaveBeenCalledTimes(1);
    expect(supervisor.getState().connection.kind).toBe('stopped');
  });

  it('re-attaches instead of falsely showing stopped when OS service stop is cancelled', async () => {
    const controlInfo: ControlFileInfo = {
      pid: 6001,
      port: 49_400,
      startedAtMs: 9000,
      token: 'e'.repeat(64),
    };
    const serviceController = makeServiceController({
      stopService: vi.fn().mockRejectedValue(new Error('UAC cancelled by user')),
    });

    const supervisor = new HostSupervisor({
      controlDir: '/service/control',
      createClient: (connection) =>
        ({
          connection,
          getLogs: vi.fn().mockResolvedValue([]),
          getStatus: vi.fn().mockResolvedValue(makeStatus({ pid: 6001 })),
        }) as unknown as HostControlClient,
      createEventStream: () => ({ start: vi.fn(), stop: vi.fn() }),
      dataDir: '/service/data',
      readControl: () => controlInfo,
      serviceController,
      sleep: noopSleep,
    });

    await supervisor.start();
    expect(serviceController.startService).not.toHaveBeenCalled();
    expect(supervisor.getState().connection.kind).toBe('connected');

    await supervisor.stop();
    expect(serviceController.stopService).toHaveBeenCalledTimes(1);
    expect(supervisor.getState().connection.kind).toBe('connected');
  });
});
