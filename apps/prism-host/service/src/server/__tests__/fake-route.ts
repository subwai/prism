import { type LoadedHostIdentity, loadOrCreateHostIdentity } from '#auth/identity';
import { createPairingState } from '#auth/pairing-window';
import { closeHostDatabase, type HostDatabase, openHostDatabase } from '#database/open';
import { HostEventBroadcaster } from '#library/event-broadcaster';
import { insertHostIdentity } from '#repositories/host-identity';
import { insertPairedDevice } from '#repositories/paired-devices';
import { handleHostRequest, type HostRouteContext } from '#server/routes/router';
import type { DeviceRole } from '@prism/shared';
import {
  generateDeviceIdentity,
  parseProtocolMessage,
  type SyncHeaders,
  type SyncServerRequest,
  type SyncServerResponse,
} from '@prism/sync';
import { Readable } from 'node:stream';
import type { GenericSchema } from 'valibot';

const SHARED_HOST_CERT = generateDeviceIdentity({ commonName: 'Test Host' });
const SHARED_PUBLIC_KEY_DER_BASE64 = Buffer.from(SHARED_HOST_CERT.publicKeyDer).toString('base64');

interface RouteCallResult {
  body: unknown;
  error: string | null;
  headers: Readonly<Record<string, string>>;
  status: number;
}

export interface FakeRouteHarness {
  call: (options: {
    body?: unknown;
    headers?: SyncHeaders;
    method: string;
    path: string;
    peerFingerprint?: string | null;
    query?: URLSearchParams;
  }) => Promise<RouteCallResult>;
  close: () => void;
  context: HostRouteContext;
  db: HostDatabase;
  identity: LoadedHostIdentity;
  libraryConfiguredCount: () => number;
  pairDevice: (options: {
    deviceId: string;
    fingerprint?: string;
    name?: string;
    role: DeviceRole;
  }) => string;
  seenDevices: string[];
  stateChangedCount: () => number;
}

/** Creates an in-memory `HostRouteContext` and a helper to invoke `handleHostRequest` directly. */
export function createFakeRouteHarness(
  overrides: Partial<HostRouteContext> & { name?: string } = {},
): FakeRouteHarness {
  const db = overrides.db ?? openHostDatabase(':memory:');
  const ownsDb = overrides.db === undefined;
  const displayName = overrides.name ?? 'Test Host';
  insertHostIdentity(db, {
    certificatePem: SHARED_HOST_CERT.certificatePem,
    hostId: 'test-host-id',
    libraryId: null,
    libraryRootFileId: null,
    libraryRootPath: null,
    libraryVolumeId: null,
    name: displayName,
    privateKeyPem: SHARED_HOST_CERT.privateKeyPem,
    role: 'read-only',
    spkiFingerprint: SHARED_HOST_CERT.fingerprint,
  });
  let identity: LoadedHostIdentity = {
    certificatePem: SHARED_HOST_CERT.certificatePem,
    hostId: 'test-host-id',
    libraryId: null,
    libraryRootFileId: null,
    libraryRootPath: null,
    libraryVolumeId: null,
    name: displayName,
    privateKeyPem: SHARED_HOST_CERT.privateKeyPem,
    publicKeyDer: SHARED_HOST_CERT.publicKeyDer,
    publicKeyDerBase64: SHARED_PUBLIC_KEY_DER_BASE64,
    role: 'read-only',
    spkiFingerprint: SHARED_HOST_CERT.fingerprint,
  };
  let stateChanged = 0;
  let libraryConfigured = 0;
  let pairedCount = 0;
  const seenDevices: string[] = [];

  const context: HostRouteContext = {
    dataDir: '/tmp/fake-host-data',
    db,
    events: new HostEventBroadcaster({ heartbeatIntervalMs: 0 }),
    getHostIdentity: () => identity,
    getLanMacAddress: () => null,
    getLibraryRuntime: () => null,
    getPublicAddress: () => null,
    nowMs: () => 1_700_000_000_000,
    onHostStateChanged: () => {
      stateChanged += 1;
    },
    onLibraryConfigured: () => {
      libraryConfigured += 1;
      return Promise.resolve();
    },
    pairingState: createPairingState(),
    prismVersion: '0.20.3',
    recordDeviceSeen: (deviceId) => {
      seenDevices.push(deviceId);
    },
    refreshHostIdentity: () => {
      identity = loadOrCreateHostIdentity(db);
      return identity;
    },
    ...overrides,
  };

  return {
    call: (options) => callHostRoute(context, options),
    close: () => {
      context.events.close();
      if (ownsDb) {
        closeHostDatabase(db);
      }
    },
    context,
    db,
    identity,
    libraryConfiguredCount: () => libraryConfigured,
    pairDevice: ({ deviceId, fingerprint, name, role }) => {
      const publicKeyFingerprint =
        fingerprint ??
        `sha256:${deviceId
          .replaceAll(/[^a-f0-9]/giu, 'a')
          .padEnd(64, '0')
          .slice(0, 64)}`;
      const pairedAtMs = context.nowMs() + pairedCount;
      pairedCount += 1;
      insertPairedDevice(db, {
        deviceId,
        lastSeenAtMs: null,
        name: name ?? deviceId,
        pairedAtMs,
        publicKeyFingerprint,
        revokedAtMs: null,
        role,
      });
      return publicKeyFingerprint;
    },
    seenDevices,
    stateChangedCount: () => stateChanged,
  };
}

/** Invokes `handleHostRequest` in-process and captures the JSON or error response. */
async function callHostRoute(
  context: HostRouteContext,
  options: {
    body?: unknown;
    headers?: SyncHeaders;
    method: string;
    path: string;
    peerFingerprint?: string | null;
    query?: URLSearchParams;
  },
): Promise<RouteCallResult> {
  let result: RouteCallResult = { body: null, error: null, headers: {}, status: 0 };

  const request: SyncServerRequest = {
    headers: options.headers ?? {},
    method: options.method,
    path: options.path,
    peerFingerprint: options.peerFingerprint ?? null,
    query: options.query ?? new URLSearchParams(),
    readJson: <TBody>(schema?: GenericSchema<unknown, TBody>): Promise<TBody> => {
      if (schema) {
        return Promise.resolve(parseProtocolMessage(schema, options.body));
      }
      return Promise.resolve(options.body as TBody);
    },
    signal: new AbortController().signal,
    stream: Readable.from([]),
  };

  const response: SyncServerResponse = {
    openEventStream: () => {
      throw new Error('openEventStream is not implemented in fake-route');
    },
    sendError: (status, message) => {
      result = { body: { error: message }, error: message, headers: {}, status };
    },
    sendJson: (status, body, headers = {}) => {
      result = { body, error: null, headers, status };
    },
    sendStream: () => {
      throw new Error('sendStream is not implemented in fake-route');
    },
  };

  await handleHostRequest(context, request, response);
  return result;
}
