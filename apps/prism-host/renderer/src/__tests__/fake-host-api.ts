import type { HostAppAPI, HostAppState, HostControlStatus, HostLogEntry } from '@prism/host-ipc';
import { IDLE_ACTIVITY } from '@prism/shared';
import type { PairedDevice } from '@prism/sync';
import { vi } from 'vitest';

const PHOTOS_ROOT = String.raw`D:\Photos`;

/** Builds a realistic connected `HostControlStatus` fixture for component tests. */
function makeHostControlStatus(overrides: Partial<HostControlStatus> = {}): HostControlStatus {
  return {
    activity: {
      ...IDLE_ACTIVITY,
      connectedClients: 2,
      details: { photos: 200, read: 150, unreadable: 1 },
      packedThumbnails: { built: 120, total: 200 },
      snapshotBuilding: false,
      updatedMs: Date.now(),
      walk: { found: 167_033, fullRead: false, looked: 12_124 },
    },
    address: { host: '::', port: 8443 },
    devices: [
      {
        deviceId: 'owner-1',
        lastSeenMs: Date.now() - 120_000,
        name: 'MacBook Pro',
        pairedAtMs: Date.now() - 86_400_000,
        publicKeyFingerprint: 'sha256:owner1',
        revokedAtMs: null,
        role: 'owner',
      },
      {
        deviceId: 'member-1',
        lastSeenMs: Date.now() - 3_600_000,
        name: 'Living Room Mac',
        pairedAtMs: Date.now() - 43_200_000,
        publicKeyFingerprint: 'sha256:member1',
        revokedAtMs: null,
        role: 'member',
      },
    ],
    diskSpace: { freeBytes: 420_000_000_000, totalBytes: 2_000_000_000_000 },
    fingerprint: 'sha256:host-fingerprint',
    hostId: 'host-abc',
    isKeepingAwake: true,
    lanAddresses: ['192.168.1.42'],
    lanMacAddress: 'a8:a1:59:11:22:33',
    libraryId: 'lib-123',
    libraryOnline: true,
    libraryRootPath: PHOTOS_ROOT,
    name: 'Studio Host',
    pairingWindow: null,
    pid: 12_345,
    prismVersion: '0.20.5',
    publicAddress: '203.0.113.10:8443',
    remoteReachability: {
      externalAddress: '203.0.113.10',
      externalPort: 8443,
      ipv6Address: null,
      kind: 'mapped',
      leaseExpiresAtMs: Date.now() + 3_600_000,
      protocol: 'upnp',
    },
    restartRequired: false,
    role: 'primary',
    settings: {
      announce: true,
      keepAwake: 'active',
      makeAllThumbnails: false,
      name: 'Studio Host',
      port: 8443,
      remoteAccess: true,
    },
    startedAtMs: Date.now() - 3_600_000,
    storedThumbnails: { bytes: 1_200_000_000, count: 48_000 },
    ...overrides,
  };
}

/** Creates a controllable fake `window.hostApp` bridge for Vitest Browser Mode tests. */
export function createFakeHostApi(initial?: Partial<HostAppState>) {
  const initialLogs: HostLogEntry[] = [
    {
      category: 'server',
      id: 1,
      level: 'info',
      message: 'Prism Host listening on port 8443',
      timeMs: Date.now() - 5000,
    },
    {
      category: 'discovery',
      id: 2,
      level: 'warn',
      message: 'mDNS query burst throttled',
      timeMs: Date.now() - 2000,
    },
    {
      category: 'auth',
      id: 3,
      level: 'error',
      message: 'Rejected unknown client certificate',
      timeMs: Date.now() - 1000,
    },
  ];

  let state: HostAppState = {
    connection: {
      kind: 'connected',
      startedByApp: true,
      status: makeHostControlStatus(),
    },
    dataDir: String.raw`C:\Users\test\AppData\Local\Prism Host`,
    logs: initialLogs,
    startOnLogin: false,
    startedByApp: true,
    ...initial,
  };

  const listeners = new Set<(next: HostAppState) => void>();
  const emit = (next: HostAppState): void => {
    state = next;
    for (const listener of listeners) {
      listener(state);
    }
  };

  const updateStatus = (updater: (current: HostControlStatus) => HostControlStatus): void => {
    if (state.connection.kind !== 'connected') {
      return;
    }
    emit({
      ...state,
      connection: {
        ...state.connection,
        status: updater(state.connection.status),
      },
    });
  };

  const mutateDevice = (
    deviceId: string,
    transform: (device: PairedDevice) => PairedDevice,
  ): PairedDevice => {
    let found: PairedDevice | null = null;
    updateStatus((current) => ({
      ...current,
      devices: current.devices.map((device) => {
        if (device.deviceId !== deviceId) {
          return device;
        }
        found = transform(device);
        return found;
      }),
    }));
    if (!found) {
      throw new Error(`Unknown device ${deviceId}`);
    }
    return found;
  };

  const api: HostAppAPI = {
    approveMassChange: vi.fn(() => Promise.resolve()),
    browseFolders: vi.fn(() =>
      Promise.resolve({
        currentPath: String.raw`D:\Photos`,
        entries: [
          {
            hasSubfolders: false,
            name: 'Archive',
            path: String.raw`D:\Photos\Archive`,
            readable: true,
          },
        ],
        parentPath: 'D:\\',
      }),
    ),
    changePrimaryAddress: vi.fn(() => Promise.resolve()),
    clearLogsView: vi.fn(() => {
      emit({ ...state, logs: [] });
      return Promise.resolve();
    }),
    clearThumbnails: vi.fn(() => {
      updateStatus((current) => ({ ...current, storedThumbnails: { bytes: 0, count: 0 } }));
      return Promise.resolve({ cleared: true as const });
    }),
    closePairingWindow: vi.fn(() => {
      updateStatus((current) => ({ ...current, pairingWindow: null }));
      return Promise.resolve({ closed: true });
    }),
    copyText: vi.fn(() => Promise.resolve()),
    decideNote: vi.fn(() => Promise.resolve()),
    getAccentColor: vi.fn(() => Promise.resolve(null)),
    getMirrorStatus: vi.fn(() =>
      Promise.resolve({
        caughtUpAtMs: null,
        firstMissingFiles: [],
        hasCompared: true,
        lastApplied: null,
        missingFiles: 0,
        primaryKey: null,
        problem: null,
      }),
    ),
    getNotesForOwner: vi.fn(() => Promise.resolve({ failedDevices: [], questions: [] })),
    getState: vi.fn(() => Promise.resolve(state)),
    makeMirror: vi.fn(() => {
      updateStatus((current) => ({ ...current, role: 'mirror' }));
      return Promise.resolve({ hostRole: 'mirror' as const });
    }),
    makePrimary: vi.fn(() => {
      updateStatus((current) => ({ ...current, role: 'primary' }));
      return Promise.resolve({ hostRole: 'primary' as const });
    }),
    onAccentColorChange: () => () => {
      // No-op in tests.
    },
    onStateChange: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    openPairingWindow: vi.fn(({ role }) => {
      const pairingWindow = {
        code: 'ABCD-EFGH',
        expiresAtMs: Date.now() + 300_000,
        maxAttempts: 5,
        role,
      };
      updateStatus((current) => ({ ...current, pairingWindow }));
      return Promise.resolve(pairingWindow);
    }),
    platform: 'win32',
    renameDevice: vi.fn(({ deviceId, name }) =>
      Promise.resolve({ device: mutateDevice(deviceId, (device) => ({ ...device, name })) }),
    ),
    resetOwnership: vi.fn(() => {
      const expiresAtMs = Date.now() + 300_000;
      updateStatus((current) => ({
        ...current,
        devices: current.devices.map((device) =>
          device.role === 'owner' ? { ...device, revokedAtMs: Date.now() } : device,
        ),
        pairingWindow: { code: 'WXYZ-1234', expiresAtMs, maxAttempts: 5, role: 'owner' },
      }));
      return Promise.resolve({ code: 'WXYZ-1234', expiresAtMs, revokedOwnerCount: 1 });
    }),
    restartHost: vi.fn(() => {
      updateStatus((current) => ({ ...current, restartRequired: false }));
      return Promise.resolve();
    }),
    revokeDevice: vi.fn((deviceId: string) => {
      if (deviceId === 'owner-1') {
        return Promise.reject(new Error('Cannot revoke the last active owner.'));
      }
      return Promise.resolve({
        device: mutateDevice(deviceId, (device) => ({ ...device, revokedAtMs: Date.now() })),
      });
    }),
    setLibraryRoot: vi.fn((folderPath: string) => {
      updateStatus((current) => ({ ...current, libraryRootPath: folderPath }));
      return Promise.resolve({ libraryId: 'lib-123', libraryRootPath: folderPath });
    }),
    setStartOnLogin: vi.fn((enabled: boolean) => {
      emit({ ...state, startOnLogin: enabled });
      return Promise.resolve({ startOnLogin: enabled });
    }),
    startHost: vi.fn(() => Promise.resolve()),
    stopHost: vi.fn(() => {
      emit({
        ...state,
        connection: { kind: 'stopped', message: 'Prism Host stopped.', startedByApp: false },
        startedByApp: false,
      });
      return Promise.resolve();
    }),
    updateDeviceRole: vi.fn(({ deviceId, role }) =>
      Promise.resolve({ device: mutateDevice(deviceId, (device) => ({ ...device, role })) }),
    ),
    updateSettings: vi.fn((patch) => {
      const currentSettings =
        state.connection.kind === 'connected'
          ? state.connection.status.settings
          : makeHostControlStatus().settings;
      const nextSettings = { ...currentSettings, ...patch };
      const restartRequired =
        state.connection.kind === 'connected' &&
        patch.port !== undefined &&
        patch.port !== state.connection.status.address.port;
      updateStatus((current) => ({
        ...current,
        name: nextSettings.name,
        restartRequired: current.restartRequired || restartRequired,
        settings: nextSettings,
      }));
      return Promise.resolve({ restartRequired, settings: nextSettings });
    }),
  };

  return { api, emit, updateStatus };
}
