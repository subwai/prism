import { authorizeRequestDevice, describeRequestDevice } from '#auth/devices';
import type { LoadedHostIdentity } from '#auth/identity';
import { finishHostPairing, startHostPairing } from '#auth/pairing';
import { isPairingWindowOpen, type PairingState } from '#auth/pairing-window';
import type { HostLogBuffer } from '#control/log-buffer';
import type { HostDatabase } from '#database/open';
import { collectLocalNetworkAddresses } from '#discovery/local-network';
import type { HostEventBroadcaster } from '#library/event-broadcaster';
import type { HostLibraryRuntime } from '#library/host-library';
import { HOST_MANAGEMENT_PATHS } from '#server/api-schemas';
import {
  handleCatalogChangesRoute,
  handleSnapshotDownloadRoute,
  handleSnapshotMetaRoute,
} from '#server/catalog-routes';
import { handleHandOverPagesRoute, handleHandOverRoute } from '#server/hand-over-routes';
import {
  handleBrowseFoldersRoute,
  handleDeviceActionRoute,
  handleDevicesListRoute,
  handleLibraryRootRoute,
  handlePairingWindowRoute,
} from '#server/management-routes';
import {
  handleOriginalRoute,
  handlePreviewRoute,
  handleThumbnailStreamRoute,
} from '#server/media-routes';
import {
  handleFollowPrimaryRoute,
  handleMassChangeApprovalRoute,
  handleMirrorRoute,
  handlePrimaryAddressRoute,
} from '#server/mirror-routes';
import {
  handleNoteDecisionRoute,
  handleNoteResultsRoute,
  handleNotesForOwnerRoute,
  handleSendNotesRoute,
} from '#server/note-routes';
import {
  handleGonePathsRoute,
  handleLibraryEntriesRoute,
  handleOperationBytesRoute,
  handleOperationPageRoute,
  handlePrimaryRecordsRoute,
} from '#server/operation-routes';
import { handleMakePrimaryRoute, handleMovePrimaryRoute } from '#server/primary-routes';
import {
  buildHostCapabilities,
  handleActivityRoute,
  handleCapabilitiesRoute,
  handleEventsRoute,
  handleStatusRoute,
} from '#server/status-routes';
import { handleUploadRoute } from '#server/upload-routes';
import {
  HOST_API_PATHS,
  HOST_API_VERSION,
  NOTE_API_PATHS,
  OPERATION_API_PATHS,
  PairingFinishRequestSchema,
  PairingStartRequestSchema,
  PRISM_HEADERS,
  ProtocolValidationError,
  type SyncServerRequest,
  type SyncServerResponse,
  SyncTransportError,
} from '@prism/sync';

const API_VERSION_HEADERS = { [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION) };

/** Dependencies and live host state passed into the HTTP/2 route handlers. */
export interface HostRouteContext {
  allowedBrowseRoots?: readonly string[];
  dataDir: string;
  db: HostDatabase;
  events: HostEventBroadcaster;
  getHostIdentity: () => LoadedHostIdentity;
  getLanMacAddress?: () => string | null;
  getLibraryRuntime: () => HostLibraryRuntime | null;
  getPublicAddress: () => string | null;
  logBuffer?: HostLogBuffer;
  nowMs: () => number;
  onHostStateChanged: () => void;
  /**
   * Opens the library runtime again for `identity` if its folder or its role changed, as after
   * an owner picks the library folder or makes the host primary.
   */
  onLibraryConfigured: (identity: LoadedHostIdentity) => Promise<void>;
  pairingState: PairingState;
  prismVersion: string;
  recordDeviceSeen: (deviceId: string) => void;
  refreshHostIdentity: () => LoadedHostIdentity;
}

/** Authorizes every incoming HTTP/2 stream using the peer's verified TLS SPKI fingerprint. */
export function authorizeHostRequest(
  context: HostRouteContext,
  info: { method: string; path: string; peerFingerprint: string | null },
): boolean {
  if (info.peerFingerprint === null) {
    context.logBuffer?.warn(
      'auth',
      `Rejected ${info.method} ${info.path}: missing client certificate.`,
    );
    return false;
  }
  if (info.path === HOST_API_PATHS.pairingStart || info.path === HOST_API_PATHS.pairingFinish) {
    return info.method === 'POST';
  }
  const authorization = authorizeRequestDevice(context.db, info.peerFingerprint, 'viewer');
  if (authorization.kind !== 'authorized') {
    const device = describeRequestDevice(context.db, info.peerFingerprint);
    context.logBuffer?.warn(
      'auth',
      `Rejected ${info.method} ${info.path}: ${authorization.reason} ${device}.`,
    );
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
    capabilities: buildHostCapabilities(
      identity,
      context.prismVersion,
      context.getLibraryRuntime(),
    ),
    db: context.db,
    hostIdentity: identity,
    lanMacAddress: context.getLanMacAddress
      ? context.getLanMacAddress()
      : collectLocalNetworkAddresses().lanMacAddress,
    nowMs: context.nowMs(),
    peerFingerprint: request.peerFingerprint,
    request: body,
    state: context.pairingState,
  });
  if (outcome.kind !== 'ok') {
    if (!isPairingWindowOpen(context.pairingState, context.nowMs())) {
      context.onHostStateChanged();
    }
    context.logBuffer?.warn('auth', `Pairing attempt failed: ${outcome.message}`);
    response.sendError(outcome.status, outcome.message);
    return;
  }
  context.logBuffer?.info('auth', `Paired ${outcome.device.role} device "${outcome.device.name}".`);
  context.onHostStateChanged();
  sendJson(response, 200, outcome.response);
}

const EXACT_ROUTES: Readonly<
  Record<
    string,
    (
      context: HostRouteContext,
      request: SyncServerRequest,
      response: SyncServerResponse,
    ) => Promise<void> | void
  >
> = {
  [HOST_API_PATHS.activity]: handleActivityRoute,
  [HOST_API_PATHS.capabilities]: handleCapabilitiesRoute,
  [HOST_API_PATHS.catalogChanges]: handleCatalogChangesRoute,
  [HOST_API_PATHS.events]: handleEventsRoute,
  [HOST_API_PATHS.foldersBrowse]: handleBrowseFoldersRoute,
  [HOST_API_PATHS.handOver]: handleHandOverRoute,
  [HOST_API_PATHS.handOverPages]: handleHandOverPagesRoute,
  [HOST_API_PATHS.pairingFinish]: handlePairingFinish,
  [HOST_API_PATHS.pairingStart]: handlePairingStart,
  [HOST_API_PATHS.snapshotDownload]: handleSnapshotDownloadRoute,
  [HOST_API_PATHS.snapshotMeta]: handleSnapshotMetaRoute,
  [HOST_API_PATHS.status]: handleStatusRoute,
  [HOST_API_PATHS.thumbnailsStream]: handleThumbnailStreamRoute,
  [HOST_MANAGEMENT_PATHS.devices]: handleDevicesListRoute,
  [HOST_MANAGEMENT_PATHS.libraryMirror]: handleMirrorRoute,
  [HOST_MANAGEMENT_PATHS.libraryMirrorApproval]: handleMassChangeApprovalRoute,
  [HOST_MANAGEMENT_PATHS.libraryMirrorPrimary]: handleFollowPrimaryRoute,
  [HOST_MANAGEMENT_PATHS.libraryMirrorPrimaryAddress]: handlePrimaryAddressRoute,
  [HOST_MANAGEMENT_PATHS.libraryPrimary]: handleMakePrimaryRoute,
  [HOST_MANAGEMENT_PATHS.libraryPrimaryMove]: handleMovePrimaryRoute,
  [HOST_MANAGEMENT_PATHS.libraryRoot]: handleLibraryRootRoute,
  [HOST_MANAGEMENT_PATHS.pairingWindow]: handlePairingWindowRoute,
  [NOTE_API_PATHS.notes]: handleSendNotesRoute,
  [NOTE_API_PATHS.notesDecision]: handleNoteDecisionRoute,
  [NOTE_API_PATHS.notesForOwner]: handleNotesForOwnerRoute,
  [NOTE_API_PATHS.notesResults]: handleNoteResultsRoute,
  [OPERATION_API_PATHS.entries]: handleLibraryEntriesRoute,
  [OPERATION_API_PATHS.fileBytes]: handleOperationBytesRoute,
  [OPERATION_API_PATHS.gonePaths]: handleGonePathsRoute,
  [OPERATION_API_PATHS.operations]: handleOperationPageRoute,
  [OPERATION_API_PATHS.primaryRecords]: handlePrimaryRecordsRoute,
};

async function dispatchHostRequest(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  const exactHandler = EXACT_ROUTES[request.path];
  if (exactHandler) {
    await exactHandler(context, request, response);
    return;
  }
  if (await handlePreviewRoute(context, request, response)) {
    return;
  }
  if (await handleOriginalRoute(context, request, response)) {
    return;
  }
  if (await handleDeviceActionRoute(context, request, response)) {
    return;
  }
  if (await handleUploadRoute(context, request, response)) {
    return;
  }
  response.sendError(404, 'Not found.');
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
