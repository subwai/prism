import { fakePairedDevices } from '#components/__tests__/fake-paired-devices';
import type {
  AppAPI,
  DiscoveredHost,
  EditsForOwner,
  HostFolderBrowseResult,
  HostRole,
  HostStatusInfo,
  HostStatusResult,
  LocalDeviceInfo,
  MirrorAndPrimary,
  MirrorStatus,
  PairedDeviceInfo,
  PairingWindowInfo,
  SavedHost,
} from '@prism/shared';
import { vi } from 'vitest';

const DEFAULT_LOCAL_DEVICE: LocalDeviceInfo = {
  deviceId: 'test-device',
  deviceName: 'Test Mac',
  fingerprint: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
};

/** How a mirror's copy is doing right after it was told which primary to copy. */
const NEW_MIRROR: MirrorStatus = {
  caughtUpAtMs: null,
  firstMissingFiles: [],
  hasCompared: false,
  keptDays: 30,
  missingFiles: 0,
  primaryKey: null,
  problem: null,
};

/** Options for seeding a stateful `fakeHosts` fixture in component tests. */
export interface FakeHostsOptions {
  discovered?: DiscoveredHost[];
  saved?: SavedHost[];
  localDevice?: LocalDeviceInfo;
  statuses?: Record<string, HostStatusInfo>;
  /** Why each host without a status can't be read; any other host is unreachable. */
  statusFailures?: Record<string, Exclude<HostStatusResult, { kind: 'online' }>>;
  devices?: Record<string, PairedDeviceInfo[]>;
  folders?: Record<string, HostFolderBrowseResult>;
  /** How each mirror's copy is doing. */
  mirrors?: Record<string, MirrorStatus>;
  /** What waits on each primary host for an owner. */
  ownerEdits?: Record<string, EditsForOwner>;
}

/**
 * Stateful fake `HostsAPI` for component tests: tracks saved and discovered hosts, notifies live
 * subscribers, and exposes spies on every IPC call.
 */
export function fakeHosts(options: FakeHostsOptions = {}) {
  let saved = [...(options.saved ?? [])];
  let discovered = [...(options.discovered ?? [])];
  const statuses = new Map<string, HostStatusInfo>(Object.entries(options.statuses ?? {}));
  const statusFailures = new Map(Object.entries(options.statusFailures ?? {}));
  const folders = new Map<string, HostFolderBrowseResult>(Object.entries(options.folders ?? {}));
  const ownerEdits = new Map<string, EditsForOwner>(Object.entries(options.ownerEdits ?? {}));
  const mirrors = new Map<string, MirrorStatus>(Object.entries(options.mirrors ?? {}));
  const nothingForOwner: EditsForOwner = { edits: [], failedDevices: [] };
  const savedListeners = new Set<(hosts: SavedHost[]) => void>();
  const discoveredListeners = new Set<(hosts: DiscoveredHost[]) => void>();
  const localDevice = options.localDevice ?? DEFAULT_LOCAL_DEVICE;

  function emitSaved() {
    const snapshot = [...saved];
    for (const listener of savedListeners) {
      listener(snapshot);
    }
  }

  function emitDiscovered() {
    const snapshot = [...discovered];
    for (const listener of discoveredListeners) {
      listener(snapshot);
    }
  }

  /** Gives a host another role, as it says itself and as this Mac remembers it. */
  function setHostRole(hostId: string, role: HostRole) {
    const status = statuses.get(hostId);
    if (status) {
      statuses.set(hostId, { ...status, role });
    }
    saved = saved.map((host) => (host.hostId === hostId ? { ...host, hostRole: role } : host));
  }

  /** Has a mirror take the primary's role. */
  function switchPrimary({ hostId, primaryHostId }: MirrorAndPrimary) {
    setHostRole(primaryHostId, 'read-only');
    setHostRole(hostId, 'primary');
    emitSaved();
    return Promise.resolve();
  }

  function settleMirrorProblem({ hostId }: { hostId: string }) {
    const mirror = mirrors.get(hostId);
    if (mirror) {
      mirrors.set(hostId, { ...mirror, problem: null });
    }
    return Promise.resolve();
  }

  const api = {
    ...fakePairedDevices(options.devices),
    approveMassChange: vi.fn<AppAPI['hosts']['approveMassChange']>(settleMirrorProblem),
    browseFolders: vi.fn<AppAPI['hosts']['browseFolders']>((hostId, folderPath) => {
      const key = `${hostId}:${folderPath ?? ''}`;
      const result = folders.get(key) ?? folders.get(folderPath ?? '');
      if (!result) {
        return Promise.reject(new Error(`Folder not found: ${folderPath ?? 'drives'}`));
      }
      return Promise.resolve(result);
    }),
    closePairingWindow: vi.fn<AppAPI['hosts']['closePairingWindow']>((hostId) => {
      const status = statuses.get(hostId);
      if (status) {
        statuses.set(hostId, { ...status, pairingOpen: false });
      }
      return Promise.resolve();
    }),
    decideEdit: vi.fn<AppAPI['hosts']['decideEdit']>(({ hostId, opId }) => {
      const waiting = ownerEdits.get(hostId) ?? nothingForOwner;
      ownerEdits.set(hostId, {
        ...waiting,
        edits: waiting.edits.filter((edit) => edit.opId !== opId),
      });
      return Promise.resolve();
    }),
    discoveredHosts: vi.fn<AppAPI['hosts']['discoveredHosts']>(() =>
      Promise.resolve([...discovered]),
    ),
    editsForOwner: vi.fn<AppAPI['hosts']['editsForOwner']>((hostId) =>
      Promise.resolve(ownerEdits.get(hostId) ?? nothingForOwner),
    ),
    followPrimary: vi.fn<AppAPI['hosts']['followPrimary']>(({ hostId, primaryHostId }) => {
      const primary = saved.find((host) => host.hostId === primaryHostId);
      const primaryKey = primary?.fingerprint ?? null;
      setHostRole(hostId, 'mirror');
      mirrors.set(hostId, { ...NEW_MIRROR, primaryKey });
      emitSaved();
      return Promise.resolve();
    }),
    getStatus: vi.fn<AppAPI['hosts']['getStatus']>((hostId) => {
      const status = statuses.get(hostId);
      if (status) {
        return Promise.resolve({ kind: 'online', status });
      }
      return Promise.resolve(
        statusFailures.get(hostId) ?? { error: 'Host is offline.', kind: 'unreachable' },
      );
    }),
    localDevice: vi.fn<AppAPI['hosts']['localDevice']>(() => Promise.resolve(localDevice)),
    makeMirror: vi.fn<AppAPI['hosts']['makeMirror']>(({ hostId, primaryHostId }) => {
      const status = statuses.get(hostId);
      const primary = saved.find((host) => host.hostId === primaryHostId);
      if (status) {
        statuses.set(hostId, { ...status, libraryId: primary?.libraryId ?? null, role: 'mirror' });
      }
      const primaryKey = primary?.fingerprint ?? null;
      mirrors.set(hostId, { ...NEW_MIRROR, primaryKey });
      return Promise.resolve();
    }),
    makePrimary: vi.fn<AppAPI['hosts']['makePrimary']>((hostId) => {
      const status = statuses.get(hostId);
      if (!status || status.role !== 'read-only') {
        return Promise.reject(new Error('The library already has a primary.'));
      }
      statuses.set(hostId, { ...status, role: 'primary' });
      return Promise.resolve();
    }),
    mirrorStatus: vi.fn<AppAPI['hosts']['mirrorStatus']>((hostId) => {
      const mirror = mirrors.get(hostId);
      return mirror
        ? Promise.resolve(mirror)
        : Promise.reject(new Error('This host isn’t a mirror.'));
    }),
    movePrimary: vi.fn<AppAPI['hosts']['movePrimary']>(switchPrimary),
    onDiscoveredHostsChange: vi.fn<AppAPI['hosts']['onDiscoveredHostsChange']>((listener) => {
      discoveredListeners.add(listener);
      return () => {
        discoveredListeners.delete(listener);
      };
    }),
    onSavedHostsChange: vi.fn<AppAPI['hosts']['onSavedHostsChange']>((listener) => {
      savedListeners.add(listener);
      return () => {
        savedListeners.delete(listener);
      };
    }),
    openPairingWindow: vi.fn<AppAPI['hosts']['openPairingWindow']>(({ hostId, role }) => {
      const status = statuses.get(hostId);
      if (status) {
        statuses.set(hostId, { ...status, pairingOpen: true });
      }
      const info: PairingWindowInfo = {
        code: 'K7M9-P4X2',
        expiresAtMs: Date.now() + 5 * 60_000,
        maxAttempts: 5,
        role,
      };
      return Promise.resolve(info);
    }),
    pair: vi.fn<AppAPI['hosts']['pair']>(() =>
      Promise.resolve({ error: 'No Prism Host in this test.', kind: 'failed' }),
    ),
    promoteMirror: vi.fn<AppAPI['hosts']['promoteMirror']>(switchPrimary),
    removeSavedHost: vi.fn<AppAPI['hosts']['removeSavedHost']>((hostId) => {
      saved = saved.filter((host) => host.hostId !== hostId);
      emitSaved();
      return Promise.resolve();
    }),
    savedHosts: vi.fn<AppAPI['hosts']['savedHosts']>(() => Promise.resolve([...saved])),
    setKeptDays: vi.fn<AppAPI['hosts']['setKeptDays']>(({ hostId, keptDays }) => {
      const mirror = mirrors.get(hostId);
      if (mirror) {
        mirrors.set(hostId, { ...mirror, keptDays });
      }
      return Promise.resolve();
    }),
    setLibraryRoot: vi.fn<AppAPI['hosts']['setLibraryRoot']>(({ hostId, path }) => {
      const name =
        path
          .replace(/[\\/]+$/u, '')
          .split(/[\\/]/u)
          .at(-1) || path;
      const libraryId = `lib-${hostId}`;
      saved = saved.map((host) =>
        host.hostId === hostId ? { ...host, libraryId, libraryName: name } : host,
      );
      emitSaved();
      return Promise.resolve({ hostId, libraryId, libraryName: name });
    }),
    startDiscovery: vi.fn<AppAPI['hosts']['startDiscovery']>(() => Promise.resolve()),
    stopDiscovery: vi.fn<AppAPI['hosts']['stopDiscovery']>(() => Promise.resolve()),
    updateAddresses: vi.fn<AppAPI['hosts']['updateAddresses']>(
      ({ customAddress, hostId, port }) => {
        const existing = saved.find((host) => host.hostId === hostId);
        if (!existing) {
          return Promise.reject(new Error('Saved host not found.'));
        }
        const updated: SavedHost = {
          ...existing,
          addresses: {
            ...existing.addresses,
            custom: customAddress === undefined ? existing.addresses.custom : customAddress,
          },
          port: port ?? existing.port,
        };
        saved = saved.map((host) => (host.hostId === hostId ? updated : host));
        emitSaved();
        return Promise.resolve(updated);
      },
    ),
    updatePrimaryAddress: vi.fn<AppAPI['hosts']['updatePrimaryAddress']>(settleMirrorProblem),
    wake: vi.fn<AppAPI['hosts']['wake']>((hostId) => {
      const host = saved.find((candidate) => candidate.hostId === hostId);
      if (!host?.lanMacAddress) {
        return Promise.resolve({
          kind: 'unavailable',
          reason: 'This host has no saved LAN MAC address yet.',
        });
      }
      return Promise.resolve({
        kind: 'sent',
        macAddress: host.lanMacAddress,
        targets: ['255.255.255.255'],
      });
    }),
  } satisfies AppAPI['hosts'];

  return Object.assign(api, {
    pushDiscovered(next: DiscoveredHost[]) {
      discovered = [...next];
      emitDiscovered();
    },
    pushSaved(next: SavedHost[]) {
      saved = [...next];
      emitSaved();
    },
    /** Has `hostId` answer with `status` from now on. */
    setStatus(hostId: string, status: HostStatusInfo) {
      statusFailures.delete(hostId);
      statuses.set(hostId, status);
    },
  });
}
