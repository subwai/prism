import { handleDeviceRoute } from '#hosts/__tests__/fake-device-routes';
import { handlePrimaryMoveRoute } from '#hosts/__tests__/fake-primary-move-routes';
import type { DeviceRole, HostRole } from '@prism/shared';
import {
  CHANGE_FORMAT_VERSION,
  consumePairingWindow,
  type DeviceIdentity,
  generateDeviceIdentity,
  HOST_API_PATHS,
  HOST_API_VERSION,
  HOST_MANAGEMENT_PATHS,
  type HostCapabilities,
  type HostPakeState,
  type HostStatus,
  Http2SyncServer,
  openPairingWindow,
  type PairedDevice,
  PairingFinishRequestSchema,
  type PairingFinishResponse,
  PairingStartRequestSchema,
  type PairingStartResponse,
  type PairingWindowState,
  respondHostPake,
  type SignedPrimaryRecord,
  SNAPSHOT_FORMAT_VERSION,
  type SyncServerRequest,
  type SyncServerResponse,
  verifyHostPake,
} from '@prism/sync';
import { onTestFinished } from 'vitest';

export interface FakeHostOptions {
  apiVersions?: number[];
  host?: string;
  hostId?: string;
  hostName?: string;
  identity?: DeviceIdentity;
  lanMacAddress?: string | null;
  lieAboutFingerprint?: boolean;
  publicAddress?: string | null;
  roleForPairing?: DeviceRole;
}

export interface FakeHost {
  authorizedFingerprints: Set<string>;
  devices: Map<string, PairedDevice>;
  finishCalls: number;
  hostRole: HostRole;
  identity: DeviceIdentity;
  libraryRoot: string | null;
  /** What it was asked to follow as the library's new primary. */
  followRequest: Record<string, unknown> | null;
  /** What it was asked to mirror; it refuses the location `/taken`. */
  mirrorRequest: Record<string, unknown> | null;
  /** What it answers when asked how its copy is doing. */
  mirrorStatus: Record<string, unknown> | null;
  /** Where it was told its primary is now. */
  newPrimaryOrigins: unknown;
  pairingWindow: PairingWindowState | null;
  port: number;
  /** Who the library's primary is, as it knows it; the newest is last. */
  primaryRecords: SignedPrimaryRecord[];
  server: Http2SyncServer;
}

interface HostRuntime {
  capabilities: () => HostCapabilities;
  fakeHost: FakeHost;
  hostId: string;
  hostName: string;
  libraryId: string | null;
  options: FakeHostOptions;
  pendingPake: Map<
    string,
    { deviceId: string; deviceName: string; fingerprint: string; state: HostPakeState }
  >;
}

async function handlePairingStart(
  runtime: HostRuntime,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  const { fakeHost, hostId, hostName, options, pendingPake } = runtime;
  if (fakeHost.pairingWindow?.status !== 'open') {
    response.sendError(403, 'Pairing window is not open.');
    return;
  }
  const body = await request.readJson(PairingStartRequestSchema);
  if (!request.peerFingerprint) {
    return response.sendError(400, 'Missing client TLS certificate.');
  }
  const pake = respondHostPake({
    clientFingerprint: request.peerFingerprint,
    clientMessage: new Uint8Array(Buffer.from(body.clientPakeMessageBase64, 'base64')),
    code: fakeHost.pairingWindow.code,
    hostFingerprint: fakeHost.identity.fingerprint,
  });
  if (pake.kind !== 'ok') {
    return response.sendError(400, pake.reason);
  }
  const sessionId = `pair-session-${pendingPake.size + 1}`;
  pendingPake.set(sessionId, {
    deviceId: body.deviceId,
    deviceName: body.deviceName,
    fingerprint: request.peerFingerprint,
    state: pake.state,
  });
  response.sendJson(200, {
    hostConfirmMacBase64: Buffer.from(pake.hostConfirmMac).toString('base64'),
    hostFingerprint: options.lieAboutFingerprint
      ? 'sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff'
      : fakeHost.identity.fingerprint,
    hostId,
    hostName,
    hostPakeMessageBase64: Buffer.from(pake.message).toString('base64'),
    sessionId,
  } satisfies PairingStartResponse);
}

async function handlePairingFinish(
  runtime: HostRuntime,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  const { fakeHost, hostId, hostName, pendingPake } = runtime;
  fakeHost.finishCalls += 1;
  const body = await request.readJson(PairingFinishRequestSchema);
  const pending = pendingPake.get(body.sessionId);
  if (!pending || fakeHost.pairingWindow?.status !== 'open') {
    return response.sendError(400, 'Unknown pairing session.');
  }
  const verified = verifyHostPake({
    clientConfirmMac: new Uint8Array(Buffer.from(body.clientConfirmMacBase64, 'base64')),
    state: pending.state,
  });
  if (verified.kind !== 'verified') {
    return response.sendError(403, verified.reason);
  }
  const grantedRole = fakeHost.pairingWindow.role;
  fakeHost.pairingWindow = consumePairingWindow(fakeHost.pairingWindow);
  pendingPake.delete(body.sessionId);
  fakeHost.authorizedFingerprints.add(pending.fingerprint);
  fakeHost.devices.set(pending.deviceId, {
    deviceId: pending.deviceId,
    lastSeenMs: Date.now(),
    name: pending.deviceName,
    pairedAtMs: Date.now(),
    publicKeyFingerprint: pending.fingerprint,
    revokedAtMs: null,
    role: grantedRole,
  });
  response.sendJson(200, {
    capabilities: runtime.capabilities(),
    hostFingerprint: fakeHost.identity.fingerprint,
    hostId,
    hostName,
    hostPublicKeyDerBase64: Buffer.from(fakeHost.identity.publicKeyDer).toString('base64'),
    lanMacAddress: runtime.options.lanMacAddress,
    role: grantedRole,
  } satisfies PairingFinishResponse);
}

async function handleManagementRequest(
  runtime: HostRuntime,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  if (
    (await handleDeviceRoute(runtime.fakeHost, request, response)) ||
    (await handlePrimaryMoveRoute(runtime.fakeHost, request, response))
  ) {
    return;
  }
  const { fakeHost } = runtime;
  const routes: Record<string, () => Promise<void> | void> = {
    [`DELETE ${HOST_MANAGEMENT_PATHS.pairingWindow}`]: () => {
      fakeHost.pairingWindow = null;
      response.sendJson(200, { closed: true });
    },
    [`GET ${HOST_API_PATHS.status}`]: () => {
      const askingDevice = [...fakeHost.devices.values()].find(
        ({ publicKeyFingerprint }) => publicKeyFingerprint === request.peerFingerprint,
      );
      response.sendJson(200, {
        capabilities: { ...runtime.capabilities(), deviceRole: askingDevice?.role },
        catalogEpoch: 'epoch-1',
        diskSpace: { freeBytes: 500_000_000_000, totalBytes: 1_000_000_000_000 },
        hostId: runtime.hostId,
        lanMacAddress: runtime.options.lanMacAddress,
        latestChangeNumber: 42,
        libraryId: runtime.libraryId,
        libraryOnline: runtime.libraryId !== null,
        name: runtime.hostName,
        pairedDeviceCount: fakeHost.devices.size,
        pairingOpen: fakeHost.pairingWindow?.status === 'open',
        publicAddress: runtime.options.publicAddress ?? null,
        role: fakeHost.hostRole,
      } satisfies HostStatus);
    },
    [`GET ${HOST_MANAGEMENT_PATHS.devices}`]: () => {
      response.sendJson(200, { devices: [...fakeHost.devices.values()] });
    },
    [`POST ${HOST_API_PATHS.foldersBrowse}`]: async () => {
      const { path: browsePath } = (await request.readJson()) as { path: string | null };
      const entries =
        browsePath === null
          ? [{ hasSubfolders: true, name: 'Photos', path: '/srv/photos', readable: true }]
          : [{ hasSubfolders: false, name: '2026', path: '/srv/photos/2026', readable: true }];
      const parentPath = browsePath === null ? null : '/';
      response.sendJson(200, { currentPath: browsePath, entries, parentPath });
    },
    [`POST ${HOST_API_PATHS.pairingFinish}`]: () => handlePairingFinish(runtime, request, response),
    [`POST ${HOST_API_PATHS.pairingStart}`]: () => handlePairingStart(runtime, request, response),
    [`POST ${HOST_MANAGEMENT_PATHS.pairingWindow}`]: async () => {
      const body = (await request.readJson()) as { role: DeviceRole; ttlMs?: number };
      const win = openPairingWindow({ role: body.role, ttlMs: body.ttlMs });
      fakeHost.pairingWindow = win;
      response.sendJson(201, {
        code: win.formattedCode,
        expiresAtMs: win.expiresAtMs,
        maxAttempts: win.maxAttempts,
        role: win.role,
      });
    },
    [`POST ${HOST_MANAGEMENT_PATHS.libraryMirror}`]: async () => {
      const body = (await request.readJson()) as Record<string, unknown>;
      if (body.location === '/taken') {
        return response.sendError(409, 'There is already a folder with files in it.');
      }
      fakeHost.mirrorRequest = body;
      response.sendJson(200, { hostRole: 'mirror' });
    },
    [`PUT ${HOST_MANAGEMENT_PATHS.libraryRoot}`]: async () => {
      const body = (await request.readJson()) as { path: string };
      fakeHost.libraryRoot = body.path;
      runtime.libraryId = 'lib-photos-1';
      response.sendJson(200, { libraryId: runtime.libraryId, libraryRootPath: body.path });
    },
  };
  const handler = routes[`${request.method} ${request.path}`];
  await (handler ? handler() : response.sendError(404, 'Not found.'));
}

/** Starts a loopback HTTP/2 fake Prism Host implementing PAKE pairing and management routes. */
export async function startFakeHost(options: FakeHostOptions = {}): Promise<FakeHost> {
  const identity = options.identity ?? generateDeviceIdentity({ commonName: 'fake-prism-host' });
  const fakeHost: FakeHost = {
    authorizedFingerprints: new Set(),
    devices: new Map(),
    finishCalls: 0,
    followRequest: null,
    hostRole: 'read-only',
    identity,
    libraryRoot: null,
    mirrorRequest: null,
    mirrorStatus: null,
    newPrimaryOrigins: null,
    pairingWindow: openPairingWindow({ role: options.roleForPairing ?? 'owner' }),
    port: 0,
    primaryRecords: [],
    server: null as unknown as Http2SyncServer,
  };
  const runtime: HostRuntime = {
    capabilities: () => ({
      apiVersions: options.apiVersions ?? [HOST_API_VERSION],
      catalogEpoch: 'epoch-1',
      catalogMigrations: ['0001_initial'],
      changeFormats: [CHANGE_FORMAT_VERSION],
      hostRole: fakeHost.hostRole,
      libraryId: runtime.libraryId,
      noteFormats: [],
      prismVersion: '0.20.2',
      snapshotFormats: [SNAPSHOT_FORMAT_VERSION],
    }),
    fakeHost,
    hostId: options.hostId ?? 'host-test-1',
    hostName: options.hostName ?? 'Test Prism Host',
    libraryId: null,
    options,
    pendingPake: new Map(),
  };
  const server = await Http2SyncServer.listen({
    authorize: ({ path: reqPath, peerFingerprint }) =>
      reqPath === HOST_API_PATHS.pairingStart ||
      reqPath === HOST_API_PATHS.pairingFinish ||
      (peerFingerprint !== null && fakeHost.authorizedFingerprints.has(peerFingerprint)),
    handler: (request, response) => handleManagementRequest(runtime, request, response),
    host: options.host,
    identity: { certificatePem: identity.certificatePem, privateKeyPem: identity.privateKeyPem },
  });
  fakeHost.server = server;
  fakeHost.port = server.address.port;
  onTestFinished(() => server.close());
  return fakeHost;
}
