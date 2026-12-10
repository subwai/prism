import { authorizeRequestDevice } from '#auth/devices';
import type { LoadedHostIdentity } from '#auth/identity';
import { finishHostPairing, startHostPairing } from '#auth/pairing';
import { isPairingWindowOpen, type PairingState } from '#auth/pairing-window';
import type { HostDatabase } from '#database/open';
import { isLibraryFolderOnline, readHostDiskSpace } from '#disk/path-safety';
import { countActivePairedDevices } from '#repositories/paired-devices';
import { HOST_MANAGEMENT_PATHS } from '#server/api-schemas';
import {
  handleBrowseFoldersRoute,
  handleDeviceActionRoute,
  handleDevicesListRoute,
  handleLibraryRootRoute,
  handlePairingWindowRoute,
} from '#server/management-routes';
import {
  CHANGE_FORMAT_VERSION,
  checkVersionCompatibility,
  ClientCapabilitiesSchema,
  HOST_API_PATHS,
  HOST_API_VERSION,
  type HostCapabilities,
  type HostStatus,
  PairingFinishRequestSchema,
  PairingStartRequestSchema,
  PRISM_HEADERS,
  ProtocolValidationError,
  SNAPSHOT_FORMAT_VERSION,
  type SyncServerRequest,
  type SyncServerResponse,
  SyncTransportError,
} from '@prism/sync';

const API_VERSION_HEADERS = {
  [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION),
};

/** Dependencies and live host state passed into the HTTP/2 route handlers. */
export interface HostRouteContext {
  allowedBrowseRoots?: readonly string[];
  dataDir: string;
  db: HostDatabase;
  getHostIdentity: () => LoadedHostIdentity;
  getPublicAddress: () => string | null;
  nowMs: () => number;
  onHostStateChanged: () => void;
  pairingState: PairingState;
  prismVersion: string;
  recordDeviceSeen: (deviceId: string) => void;
  refreshHostIdentity: () => LoadedHostIdentity;
}

/** Builds the Phase 1 `HostCapabilities` document advertised to clients. */
export function buildHostCapabilities(
  identity: LoadedHostIdentity,
  prismVersion: string,
): HostCapabilities {
  return {
    apiVersions: [HOST_API_VERSION],
    catalogEpoch: null,
    catalogMigrations: [],
    changeFormats: [CHANGE_FORMAT_VERSION],
    hostRole: identity.role,
    libraryId: identity.libraryId,
    noteFormats: [],
    prismVersion,
    snapshotFormats: [SNAPSHOT_FORMAT_VERSION],
  };
}

function isPairingPath(pathname: string): boolean {
  return pathname === HOST_API_PATHS.pairingStart || pathname === HOST_API_PATHS.pairingFinish;
}

/**
 * Authorizes every incoming HTTP/2 stream before any route handler runs.
 *
 * Pairing routes still require a client TLS certificate (to bind PAKE to the peer's public key)
 * and never skip pairing windows based on IP address. All other routes require a non-revoked
 * paired device.
 */
export function authorizeHostRequest(
  context: HostRouteContext,
  info: { method: string; path: string; peerFingerprint: string | null },
): boolean {
  if (info.peerFingerprint === null) {
    return false;
  }
  if (isPairingPath(info.path)) {
    return info.method === 'POST';
  }
  const authorization = authorizeRequestDevice(context.db, info.peerFingerprint, 'viewer');
  if (authorization.kind !== 'authorized') {
    return false;
  }
  context.recordDeviceSeen(authorization.device.deviceId);
  return true;
}

function readRequestedApiVersion(request: SyncServerRequest): string | null {
  const header = request.headers[PRISM_HEADERS.apiVersion];
  if (typeof header === 'string') {
    return header.trim();
  }
  if (Array.isArray(header) && typeof header[0] === 'string') {
    return header[0].trim();
  }
  return null;
}

function sendJson(response: SyncServerResponse, status: number, body: unknown): void {
  response.sendJson(status, body, API_VERSION_HEADERS);
}

async function handlePairingStart(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  const body = await request.readJson(PairingStartRequestSchema);
  const wasOpen = isPairingWindowOpen(context.pairingState, context.nowMs());
  const outcome = startHostPairing({
    db: context.db,
    hostIdentity: context.getHostIdentity(),
    nowMs: context.nowMs(),
    peerFingerprint: request.peerFingerprint,
    request: body,
    state: context.pairingState,
  });
  if (wasOpen && !isPairingWindowOpen(context.pairingState, context.nowMs())) {
    context.onHostStateChanged();
  }
  if (outcome.kind !== 'ok') {
    response.sendError(outcome.status, outcome.message);
    return;
  }
  sendJson(response, 200, outcome.response);
}

async function handlePairingFinish(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  const body = await request.readJson(PairingFinishRequestSchema);
  const identity = context.getHostIdentity();
  const outcome = finishHostPairing({
    capabilities: buildHostCapabilities(identity, context.prismVersion),
    db: context.db,
    hostIdentity: identity,
    nowMs: context.nowMs(),
    peerFingerprint: request.peerFingerprint,
    request: body,
    state: context.pairingState,
  });
  if (outcome.kind !== 'ok') {
    if (!isPairingWindowOpen(context.pairingState, context.nowMs())) {
      context.onHostStateChanged();
    }
    response.sendError(outcome.status, outcome.message);
    return;
  }
  context.onHostStateChanged();
  sendJson(response, 200, outcome.response);
}

async function handleCapabilities(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  const capabilities = buildHostCapabilities(context.getHostIdentity(), context.prismVersion);
  if (request.method === 'GET') {
    sendJson(response, 200, capabilities);
    return;
  }
  if (request.method === 'POST') {
    const clientCapabilities = await request.readJson(ClientCapabilitiesSchema);
    const compatibility = checkVersionCompatibility(clientCapabilities, capabilities);
    sendJson(response, 200, { capabilities, compatibility });
    return;
  }
  response.sendError(405, 'Method not allowed.');
}

async function handleStatus(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  if (request.method !== 'GET') {
    response.sendError(405, 'Method not allowed.');
    return;
  }
  const identity = context.getHostIdentity();
  const libraryOnline = await isLibraryFolderOnline(identity.libraryRootPath);
  const diskSpace = await readHostDiskSpace(identity.libraryRootPath ?? context.dataDir);
  const status: HostStatus = {
    capabilities: buildHostCapabilities(identity, context.prismVersion),
    catalogEpoch: null,
    diskSpace,
    hostId: identity.hostId,
    latestChangeNumber: 0,
    libraryId: identity.libraryId,
    libraryOnline,
    name: identity.name,
    pairedDeviceCount: countActivePairedDevices(context.db),
    pairingOpen: isPairingWindowOpen(context.pairingState, context.nowMs()),
    publicAddress: context.getPublicAddress(),
    role: identity.role,
  };
  sendJson(response, 200, status);
}

async function dispatchHostRequest(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  switch (request.path) {
    case HOST_API_PATHS.pairingStart: {
      await handlePairingStart(context, request, response);
      return;
    }
    case HOST_API_PATHS.pairingFinish: {
      await handlePairingFinish(context, request, response);
      return;
    }
    case HOST_API_PATHS.capabilities: {
      await handleCapabilities(context, request, response);
      return;
    }
    case HOST_API_PATHS.status: {
      await handleStatus(context, request, response);
      return;
    }
    case HOST_MANAGEMENT_PATHS.pairingWindow: {
      await handlePairingWindowRoute(context, request, response);
      return;
    }
    case HOST_MANAGEMENT_PATHS.devices: {
      handleDevicesListRoute(context, request, response);
      return;
    }
    case HOST_API_PATHS.foldersBrowse: {
      await handleBrowseFoldersRoute(context, request, response);
      return;
    }
    case HOST_MANAGEMENT_PATHS.libraryRoot: {
      await handleLibraryRootRoute(context, request, response);
      return;
    }
    default: {
      if (await handleDeviceActionRoute(context, request, response)) {
        return;
      }
      response.sendError(404, 'Not found.');
    }
  }
}

/** Handles one authorized HTTP/2 request with protocol-version and validation error checks. */
export async function handleHostRequest(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  const requestedApiVersion = readRequestedApiVersion(request);
  if (requestedApiVersion !== null && requestedApiVersion !== String(HOST_API_VERSION)) {
    const parsedVersion = Number(requestedApiVersion);
    const guidance =
      Number.isInteger(parsedVersion) && parsedVersion > HOST_API_VERSION
        ? `Prism Host only supports API v${HOST_API_VERSION}; update Prism Host.`
        : `This client requested unsupported Host API version "${requestedApiVersion}"; update Prism.`;
    response.sendError(426, guidance);
    return;
  }

  try {
    await dispatchHostRequest(context, request, response);
  } catch (error) {
    if (error instanceof ProtocolValidationError) {
      response.sendError(400, error.message);
      return;
    }
    if (error instanceof SyncTransportError) {
      response.sendError(error.status ?? 400, error.message);
      return;
    }
    throw error;
  }
}
