import type { HostConnectionPool } from '#hosts/connection/connection-pool';
import type { HostApiDeps } from '#hosts/host-api';
import type {
  HostAddressPatch,
  HostMetadataPatch,
  HostStore,
  StoredDeviceIdentity,
} from '#hosts/store';
import type { SavedHost } from '@prism/shared';
import {
  CHANGE_FORMAT_VERSION,
  type DeviceRole,
  generateDeviceIdentity,
  HOST_API_PATHS,
  HOST_API_VERSION,
  HOST_MANAGEMENT_PATHS,
  type HostRole,
  type HostStatus,
  type MirrorStatus,
  OPERATION_API_PATHS,
  type SignedPrimaryRecord,
  SNAPSHOT_FORMAT_VERSION,
  SyncTransportError,
} from '@prism/sync';
import path from 'node:path';
import { type BaseIssue, type BaseSchema, parse } from 'valibot';

const OWNER_IDENTITY = generateDeviceIdentity({ commonName: 'prism-role-test-owner' });
const STORED_OWNER_IDENTITY: StoredDeviceIdentity = {
  certificatePem: OWNER_IDENTITY.certificatePem,
  deviceId: 'owner-device-1',
  deviceName: 'Owner Mac',
  fingerprint: OWNER_IDENTITY.fingerprint,
  privateKeyPem: OWNER_IDENTITY.privateKeyPem,
  publicKeyDerBase64: Buffer.from(OWNER_IDENTITY.publicKeyDer).toString('base64'),
};

export interface FakeHostState {
  deviceRole: DeviceRole;
  fingerprint: string;
  followRequest: Record<string, unknown> | null;
  hostId: string;
  hostRole: HostRole;
  libraryId: string | null;
  mirrorRequest: Record<string, unknown> | null;
  mirrorStatus: MirrorStatus | null;
  newPrimaryOrigins: string[] | null;
  online: boolean;
  pairingWindow: { formattedCode: string; role: DeviceRole } | null;
  port: number;
  primaryRecords: SignedPrimaryRecord[];
  publicAddress: string | null;
}

interface FakeJsonRequest {
  body?: Record<string, unknown>;
  method: string;
  path: string;
  schema?: BaseSchema<unknown, unknown, BaseIssue<unknown>>;
}

function cloneHost(host: SavedHost): SavedHost {
  return { ...host, addresses: { ...host.addresses } };
}

function makeFakeHostState(
  hostId: string,
  options: Pick<
    FakeHostState,
    'deviceRole' | 'fingerprint' | 'libraryId' | 'port' | 'publicAddress'
  >,
): FakeHostState {
  return {
    ...options,
    followRequest: null,
    hostId,
    hostRole: 'primary',
    mirrorRequest: null,
    mirrorStatus: null,
    newPrimaryOrigins: null,
    online: true,
    pairingWindow: null,
    primaryRecords: [],
  };
}

function hostStatusOf(host: FakeHostState): HostStatus {
  return {
    capabilities: {
      apiVersions: [HOST_API_VERSION],
      catalogEpoch: 'epoch-1',
      catalogMigrations: ['0001_initial'],
      changeFormats: [CHANGE_FORMAT_VERSION],
      deviceRole: host.deviceRole,
      hostRole: host.hostRole,
      libraryId: host.libraryId,
      noteFormats: [],
      prismVersion: '0.20.2',
      snapshotFormats: [SNAPSHOT_FORMAT_VERSION],
    },
    catalogEpoch: 'epoch-1',
    diskSpace: { freeBytes: 500_000_000_000, totalBytes: 1_000_000_000_000 },
    hostId: host.hostId,
    latestChangeNumber: 42,
    libraryId: host.libraryId,
    libraryOnline: host.libraryId !== null,
    name: host.hostId === 'primary' ? 'Primary Host' : 'Mirror Host',
    pairedDeviceCount: 1,
    pairingOpen: host.pairingWindow !== null,
    publicAddress: host.publicAddress,
    role: host.hostRole,
  };
}

type RouteHandler = (host: FakeHostState, body?: Record<string, unknown>) => unknown;

const ROUTES: Record<string, RouteHandler> = {
  [`DELETE ${HOST_MANAGEMENT_PATHS.pairingWindow}`]: (host) => {
    host.pairingWindow = null;
    return { closed: true };
  },
  [`GET ${HOST_API_PATHS.status}`]: (host) => hostStatusOf(host),
  [`GET ${HOST_MANAGEMENT_PATHS.libraryMirror}`]: (host) => {
    if (!host.mirrorStatus) {
      throw new SyncTransportError('http-error', 'Host is not a mirror.', { status: 404 });
    }
    return host.mirrorStatus;
  },
  [`GET ${OPERATION_API_PATHS.primaryRecords}`]: (host) => ({ records: host.primaryRecords }),
  [`POST ${HOST_MANAGEMENT_PATHS.libraryMirror}`]: (host, body) => {
    if (body?.location === '/taken') {
      throw new SyncTransportError('http-error', 'There is already a folder with files in it.', {
        status: 409,
      });
    }
    host.mirrorRequest = body ?? null;
    host.hostRole = 'mirror';
    return { hostRole: 'mirror' };
  },
  [`POST ${HOST_MANAGEMENT_PATHS.libraryMirrorPrimary}`]: (host, body) => {
    host.followRequest = body ?? null;
    host.hostRole = 'mirror';
    return { hostRole: 'mirror' };
  },
  [`POST ${HOST_MANAGEMENT_PATHS.libraryPrimary}`]: (host, body) => {
    host.hostRole = 'primary';
    host.primaryRecords.push(body?.record as SignedPrimaryRecord);
    return { hostRole: 'primary' };
  },
  [`POST ${HOST_MANAGEMENT_PATHS.libraryPrimaryMove}`]: (host, body) => {
    host.hostRole = 'read-only';
    host.primaryRecords.push(body?.record as SignedPrimaryRecord);
    return { hostRole: 'read-only' };
  },
  [`POST ${HOST_MANAGEMENT_PATHS.pairingWindow}`]: (host, body) => {
    const role = (body?.role as DeviceRole | undefined) ?? 'viewer';
    host.pairingWindow = { formattedCode: 'ABCD-2345', role };
    return { code: 'ABCD-2345', expiresAtMs: Date.now() + 60_000, maxAttempts: 5, role };
  },
  [`PUT ${HOST_MANAGEMENT_PATHS.libraryMirrorPrimaryAddress}`]: (host, body) => {
    if (host.deviceRole !== 'owner') {
      throw new SyncTransportError('http-error', 'Only an owner can do this.', { status: 403 });
    }
    host.newPrimaryOrigins = (body?.primaryOrigins as string[] | undefined) ?? null;
    return { ok: true };
  },
};

function handleRequest(host: FakeHostState, request: FakeJsonRequest): { body: unknown } {
  if (!host.online) {
    throw new SyncTransportError('connection-closed', `Host ${host.hostId} is offline`);
  }
  const route = ROUTES[`${request.method} ${request.path}`];
  if (!route) {
    throw new SyncTransportError('http-error', `Unhandled route: ${request.path}`, { status: 404 });
  }
  const raw = route(host, request.body);
  return { body: request.schema ? parse(request.schema, raw) : raw };
}

function createMemoryStore(savedHosts: Map<string, SavedHost>): HostStore {
  return {
    getOrCreateIdentity: () => Promise.resolve({ ...STORED_OWNER_IDENTITY }),
    getSavedHost: (hostId: string) => {
      const host = savedHosts.get(hostId);
      return Promise.resolve(host ? cloneHost(host) : undefined);
    },
    listSavedHosts: () => Promise.resolve(Array.from(savedHosts.values(), cloneHost)),
    updateHostAddresses: (hostId: string, patch: HostAddressPatch) => {
      const existing = savedHosts.get(hostId);
      if (!existing) {
        return Promise.reject(new Error(`Unknown saved host: ${hostId}`));
      }
      const addresses = {
        custom: patch.custom === undefined ? existing.addresses.custom : patch.custom,
        local: patch.local === undefined ? existing.addresses.local : patch.local,
        public: patch.public === undefined ? existing.addresses.public : patch.public,
      };
      const updated: SavedHost = { ...existing, addresses, port: patch.port ?? existing.port };
      savedHosts.set(hostId, updated);
      return Promise.resolve(cloneHost(updated));
    },
    updateHostMetadata: (hostId: string, patch: HostMetadataPatch) => {
      const existing = savedHosts.get(hostId);
      if (!existing) {
        return Promise.resolve();
      }
      const updated: SavedHost = {
        ...existing,
        displayName: patch.displayName ?? existing.displayName,
        hostRole: patch.hostRole ?? existing.hostRole,
        lastConnectedMs: patch.lastConnectedMs ?? existing.lastConnectedMs,
        libraryId: patch.libraryId === undefined ? existing.libraryId : patch.libraryId,
        libraryName: patch.libraryName === undefined ? existing.libraryName : patch.libraryName,
        role: patch.role ?? existing.role,
      };
      savedHosts.set(hostId, updated);
      return Promise.resolve(cloneHost(updated));
    },
  } as unknown as HostStore;
}

/** In-memory `HostApiDeps` with two paired hosts (`primary` and `mirror`). */
export function createFakeRoleDeps(libraryPath: string, mirrorRole: DeviceRole = 'owner') {
  const baseName = path.win32.basename(libraryPath.replace(/[\\/]+$/u, ''));
  const libraryName = baseName.length > 0 ? baseName : libraryPath;
  const primary = makeFakeHostState('primary', {
    deviceRole: 'owner',
    fingerprint: `sha256:${'1'.repeat(64)}`,
    libraryId: 'lib-photos-1',
    port: 8443,
    publicAddress: '198.51.100.25',
  });
  const mirror = makeFakeHostState('mirror', {
    deviceRole: mirrorRole,
    fingerprint: `sha256:${'2'.repeat(64)}`,
    libraryId: null,
    port: 8444,
    publicAddress: null,
  });
  const hostsById = new Map([
    ['primary', primary],
    ['mirror', mirror],
  ]);
  const baseSaved = { lastConnectedMs: 1_700_000_000_000, pairedAtMs: 1_700_000_000_000 };
  const primarySaved: SavedHost = {
    ...baseSaved,
    addresses: { custom: 'photos.example.net', local: '127.0.0.1', public: null },
    displayName: 'Primary Host',
    fingerprint: primary.fingerprint,
    hostId: 'primary',
    hostRole: 'primary',
    libraryId: 'lib-photos-1',
    libraryName,
    port: primary.port,
    role: 'owner',
  };
  const mirrorSaved: SavedHost = {
    ...baseSaved,
    addresses: { custom: null, local: '127.0.0.1', public: null },
    displayName: 'Mirror Host',
    fingerprint: mirror.fingerprint,
    hostId: 'mirror',
    hostRole: null,
    libraryId: null,
    libraryName: null,
    port: mirror.port,
    role: mirrorRole,
  };
  const store = createMemoryStore(
    new Map([
      ['primary', primarySaved],
      ['mirror', mirrorSaved],
    ]),
  );
  const pool = {
    withClient: <Result>(
      hostId: string,
      fn: (client: {
        requestJson: (request: FakeJsonRequest) => Promise<unknown>;
      }) => Promise<Result>,
    ): Promise<Result> => {
      const host = hostsById.get(hostId);
      if (!host) {
        return Promise.reject(new Error(`Unknown host: ${hostId}`));
      }
      return fn({
        requestJson: (request) => Promise.resolve().then(() => handleRequest(host, request)),
      });
    },
  } as unknown as HostConnectionPool;

  const deps: HostApiDeps = { pool, store };
  return { deps, mirror, primary, store };
}
