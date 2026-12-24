import {
  changeHostPairedDeviceRole,
  listHostPairedDevices,
  renameHostPairedDevice,
  resetHostOwnership,
  revokeHostPairedDevice,
} from '#auth/devices';
import type { LoadedHostIdentity } from '#auth/identity';
import {
  closeHostPairingWindow,
  createPairingState,
  openHostPairingWindow,
} from '#auth/pairing-window';
import { ControlEventBroadcaster } from '#control/control-events';
import type { ControlRouteContext } from '#control/control-route-context';
import { handleControlRequest } from '#control/control-routes';
import { HostLogBuffer } from '#control/log-buffer';
import type { HostControlStatus } from '#control/types';
import { closeHostDatabase, type HostDatabase, openHostDatabase } from '#database/open';
import { insertHostIdentity } from '#repositories/host-identity';
import { insertPairedDevice } from '#repositories/paired-devices';
import { idleHostActivity } from '#server/routes/status';
import type { DeviceRole, HostRole } from '@prism/shared';
import { generateDeviceIdentity } from '@prism/sync';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';

const SHARED_HOST_CERT = generateDeviceIdentity({ commonName: 'Test Host' });
const SHARED_PUBLIC_KEY_DER_BASE64 = Buffer.from(SHARED_HOST_CERT.publicKeyDer).toString('base64');

export interface FakeControlCallResult {
  json: unknown;
  status: number;
  text: string;
}

/** Minimal `HostControlStatus` snapshot for direct unit tests of control routes and events. */
export function makeFakeControlStatus(
  overrides: Partial<HostControlStatus> = {},
): HostControlStatus {
  return {
    activity: idleHostActivity(0, 1_700_000_000_000),
    address: { host: '127.0.0.1', port: 8443 },
    devices: [],
    diskSpace: null,
    fingerprint: `sha256:${'a'.repeat(64)}`,
    hostId: 'host-test',
    isKeepingAwake: false,
    lanAddresses: ['192.168.1.10'],
    lanMacAddress: null,
    libraryId: null,
    libraryOnline: false,
    libraryRootPath: null,
    name: 'Test Host',
    pairingWindow: null,
    pid: process.pid,
    prismVersion: '0.0.0-test',
    publicAddress: null,
    remoteReachability: { kind: 'disabled' },
    restartRequired: false,
    role: 'read-only',
    settings: {
      announce: false,
      keepAwake: 'active',
      makeAllThumbnails: false,
      name: 'Test Host',
      port: 8443,
      remoteAccess: false,
    },
    startedAtMs: 1_700_000_000_000,
    storedThumbnails: null,
    ...overrides,
  };
}

/** Creates an in-memory `ControlRouteContext` backed by `:memory:` `host.db` with zero servers. */
export function createFakeControlHarness(
  overrides: Partial<ControlRouteContext> & {
    heartbeatIntervalMs?: number;
    name?: string;
    nowMs?: () => number;
    role?: HostRole;
  } = {},
) {
  const db: HostDatabase = openHostDatabase(':memory:');
  const nowMs = overrides.nowMs ?? (() => 1_700_000_000_000);
  const displayName = overrides.name ?? 'Test Host';
  const identityRecord = {
    certificatePem: SHARED_HOST_CERT.certificatePem,
    hostId: 'host-test',
    libraryId: null,
    libraryRootFileId: null,
    libraryRootPath: null,
    libraryVolumeId: null,
    name: displayName,
    privateKeyPem: SHARED_HOST_CERT.privateKeyPem,
    role: overrides.role ?? 'read-only',
    spkiFingerprint: SHARED_HOST_CERT.fingerprint,
  };
  insertHostIdentity(db, identityRecord);
  const identity: LoadedHostIdentity = {
    ...identityRecord,
    publicKeyDer: SHARED_HOST_CERT.publicKeyDer,
    publicKeyDerBase64: SHARED_PUBLIC_KEY_DER_BASE64,
  };
  const pairingState = createPairingState();
  const logBuffer = new HostLogBuffer({ nowMs });
  let currentRole: HostRole = overrides.role ?? 'read-only';
  let shutdownCount = 0;
  let pairedCount = 0;
  const getStatus = (): HostControlStatus =>
    makeFakeControlStatus({
      devices: listHostPairedDevices(db),
      fingerprint: identity.spkiFingerprint,
      hostId: identity.hostId,
      name: identity.name,
      pairingWindow: pairingState.activeWindow
        ? {
            code: pairingState.activeWindow.formattedCode,
            expiresAtMs: pairingState.activeWindow.expiresAtMs,
            maxAttempts: pairingState.activeWindow.maxAttempts,
            role: pairingState.activeWindow.role,
          }
        : null,
      role: currentRole,
    });

  const events = new ControlEventBroadcaster({
    getStatus,
    heartbeatIntervalMs: overrides.heartbeatIntervalMs ?? 0,
    logBuffer,
    nowMs,
  });

  const context: ControlRouteContext = {
    approveMassChange: () => false,
    changePrimaryAddress: () =>
      Promise.resolve({ kind: 'error', message: 'This host isn’t a mirror.', status: 409 }),
    clearThumbnails: () => Promise.resolve(false),
    closePairingWindow: () => closeHostPairingWindow(pairingState, nowMs()),
    configureLibraryRoot: (folderPath) =>
      Promise.resolve({ kind: 'ok', libraryId: 'lib-1', libraryRootPath: folderPath }),
    events,
    getFreshStatus: () => Promise.resolve(getStatus()),
    getMirrorStatus: () => null,
    logBuffer,
    makeMirror: () =>
      Promise.resolve({ kind: 'error', message: 'Not implemented in fake.', status: 409 }),
    makePrimary: () => {
      if (currentRole === 'primary') {
        return Promise.resolve({ kind: 'refused', reason: 'Already primary.' });
      }
      currentRole = 'primary';
      return Promise.resolve({ hostRole: 'primary', kind: 'ok' });
    },
    openPairingWindow: ({ role, ttlMs }) => {
      const { expiresAtMs, formattedCode, maxAttempts } = openHostPairingWindow(pairingState, {
        nowMs: nowMs(),
        role,
        ttlMs,
      });
      return { code: formattedCode, expiresAtMs, maxAttempts, role };
    },
    renameDevice: ({ deviceId, name }) => renameHostPairedDevice(db, { deviceId, name }),
    requestShutdown: () => {
      shutdownCount += 1;
    },
    resetOwnership: (ttlMs) => {
      const { revokedOwnerCount, window } = resetHostOwnership(db, pairingState, {
        nowMs: nowMs(),
        ttlMs,
      });
      return { code: window.formattedCode, expiresAtMs: window.expiresAtMs, revokedOwnerCount };
    },
    revokeDevice: (deviceId) =>
      revokeHostPairedDevice(db, { actorRole: 'owner', deviceId, nowMs: nowMs() }),
    updateDeviceRole: ({ deviceId, role }) =>
      changeHostPairedDeviceRole(db, { actorRole: 'owner', deviceId, role }),
    updateSettings: (patch) =>
      Promise.resolve({
        restartRequired: false,
        settings: { ...getStatus().settings, ...patch },
      }),
    ...overrides,
  };

  return {
    call: (options: { body?: string | object; method: string; path: string }) =>
      callControlRoute(context, options),
    close: () => {
      events.close();
      closeHostDatabase(db);
    },
    context,
    db,
    events,
    identity,
    logBuffer,
    pairDevice: (deviceId: string, role: DeviceRole, name = deviceId) => {
      const fingerprint = `sha256:${deviceId
        .replaceAll(/[^a-f0-9]/giu, 'b')
        .padEnd(64, '0')
        .slice(0, 64)}`;
      const pairedAtMs = nowMs() + pairedCount;
      pairedCount += 1;
      insertPairedDevice(db, {
        deviceId,
        lastSeenAtMs: null,
        name,
        pairedAtMs,
        publicKeyFingerprint: fingerprint,
        revokedAtMs: null,
        role,
      });
      return fingerprint;
    },
    pairingState,
    shutdownCount: () => shutdownCount,
  };
}

/** Invokes `handleControlRequest` directly in-process with mock HTTP request/response streams. */
async function callControlRoute(
  context: ControlRouteContext,
  options: { body?: string | object; method: string; path: string },
): Promise<FakeControlCallResult> {
  let payload: string | null = null;
  if (options.body !== undefined) {
    payload = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
  }
  const req = Readable.from(
    payload === null ? [] : [Buffer.from(payload, 'utf8')],
  ) as unknown as IncomingMessage;
  req.method = options.method;
  req.url = options.path;
  req.headers = payload === null ? {} : { 'content-type': 'application/json' };

  const chunks: Buffer[] = [];
  const listeners = new Map<string, (() => void)[]>();
  const emit = (event: string) => {
    for (const listener of listeners.get(event) ?? []) {
      listener();
    }
    listeners.delete(event);
  };
  let status = 200;
  let ended = false;
  let headersSent = false;
  const mockRes = {
    destroyed: false,
    end: (chunk?: string | Buffer) => {
      if (chunk !== undefined) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8'));
      }
      ended = true;
      emit('finish');
      emit('close');
      return mockRes;
    },
    flushHeaders: () => {
      headersSent = true;
    },
    get headersSent() {
      return headersSent;
    },
    once: (event: string, listener: () => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      return mockRes;
    },
    setHeader: () => mockRes,
    statusCode: 200,
    get writableEnded() {
      return ended;
    },
    write: (chunk: string | Buffer) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8'));
      return true;
    },
    writeHead: (code: number) => {
      status = code;
      mockRes.statusCode = code;
      headersSent = true;
      return mockRes;
    },
  };
  await handleControlRequest(context, req, mockRes as unknown as ServerResponse);
  const text = Buffer.concat(chunks).toString('utf8');
  return { json: text.length > 0 ? safeParseJson(text) : null, status, text };
}

function safeParseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
