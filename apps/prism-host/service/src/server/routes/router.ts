import { authorizeRequestDevice, describeRequestDevice } from '#auth/devices';
import type { LoadedHostIdentity } from '#auth/identity';
import type { PairingState } from '#auth/pairing-window';
import type { HostLogBuffer } from '#control/log-buffer';
import type { HostDatabase } from '#database/open';
import type { HostEventBroadcaster } from '#library/event-broadcaster';
import type { HostLibraryRuntime } from '#library/host-library';
import {
  handleCatalogChangesRoute,
  handleEntryNumbersRoute,
  handleSnapshotDownloadRoute,
  handleSnapshotMetaRoute,
} from '#server/routes/catalog';
import { answerBadRequest, requireOwner } from '#server/routes/guards';
import { handleHandOverPagesRoute, handleHandOverRoute } from '#server/routes/hand-over';
import {
  handleBrowseFoldersRoute,
  handleDeviceChangeRoute,
  handleDevicesListRoute,
  handleLibraryRootRoute,
  handlePairingWindowRoute,
} from '#server/routes/management';
import {
  handleOriginalRoute,
  handlePreviewRoute,
  handleThumbnailStreamRoute,
} from '#server/routes/media';
import {
  handleFollowPrimaryRoute,
  handleKeptDaysRoute,
  handleMassChangeApprovalRoute,
  handleMirrorRoute,
  handlePrimaryAddressRoute,
} from '#server/routes/mirror';
import { handleNoteResultsRoute, handleSendNotesRoute } from '#server/routes/note';
import {
  handleGonePathsRoute,
  handleLibraryEntriesRoute,
  handleOperationBytesRoute,
  handleOperationPageRoute,
} from '#server/routes/operation';
import { handlePairingFinishRoute, handlePairingStartRoute } from '#server/routes/pairing';
import {
  handleMakePrimaryRoute,
  handleMovePrimaryRoute,
  handlePrimaryRecordsRoute,
} from '#server/routes/primary';
import {
  handleActivityRoute,
  handleCapabilitiesRoute,
  handleEventsRoute,
  handleStatusRoute,
} from '#server/routes/status';
import { handleUploadRoute } from '#server/routes/upload';
import {
  HOST_API_PATHS,
  HOST_API_VERSION,
  HOST_MANAGEMENT_PATHS,
  NOTE_API_PATHS,
  OPERATION_API_PATHS,
  PRISM_HEADERS,
  readSingleHeader,
  type SyncServerRequest,
  type SyncServerResponse,
} from '@prism/sync';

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

/** What a route for an owner reads of a request, to the network's server or the control server. */
export type OwnerRequest = Pick<SyncServerRequest, 'method' | 'path' | 'readJson'>;
export type OwnerResponse = Pick<SyncServerResponse, 'sendError' | 'sendJson'>;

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

type HostRoute = (
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
) => Promise<void> | void;

/** Routes that only an owner's device may use, which is checked before they are called. */
const OWNER_ROUTES: Readonly<Record<string, HostRoute>> = {
  [HOST_API_PATHS.foldersBrowse]: handleBrowseFoldersRoute,
  [HOST_MANAGEMENT_PATHS.devices]: handleDevicesListRoute,
  [HOST_MANAGEMENT_PATHS.libraryMirrorApproval]: handleMassChangeApprovalRoute,
  [HOST_MANAGEMENT_PATHS.libraryMirrorKeptDays]: handleKeptDaysRoute,
  [HOST_MANAGEMENT_PATHS.libraryMirrorPrimary]: handleFollowPrimaryRoute,
  [HOST_MANAGEMENT_PATHS.libraryMirrorPrimaryAddress]: handlePrimaryAddressRoute,
  [HOST_MANAGEMENT_PATHS.libraryRoot]: handleLibraryRootRoute,
  [HOST_MANAGEMENT_PATHS.pairingWindow]: handlePairingWindowRoute,
};

/** Routes for any paired device, or that check for themselves what its role allows. */
const EXACT_ROUTES: Readonly<Record<string, HostRoute>> = {
  [HOST_API_PATHS.activity]: handleActivityRoute,
  [HOST_API_PATHS.capabilities]: handleCapabilitiesRoute,
  [HOST_API_PATHS.catalogChanges]: handleCatalogChangesRoute,
  [HOST_API_PATHS.entryNumbers]: handleEntryNumbersRoute,
  [HOST_API_PATHS.events]: handleEventsRoute,
  [HOST_API_PATHS.handOver]: handleHandOverRoute,
  [HOST_API_PATHS.handOverPages]: handleHandOverPagesRoute,
  [HOST_API_PATHS.pairingFinish]: handlePairingFinishRoute,
  [HOST_API_PATHS.pairingStart]: handlePairingStartRoute,
  [HOST_API_PATHS.snapshotDownload]: handleSnapshotDownloadRoute,
  [HOST_API_PATHS.snapshotMeta]: handleSnapshotMetaRoute,
  [HOST_API_PATHS.status]: handleStatusRoute,
  [HOST_API_PATHS.thumbnailsStream]: handleThumbnailStreamRoute,
  [HOST_MANAGEMENT_PATHS.libraryMirror]: handleMirrorRoute,
  [HOST_MANAGEMENT_PATHS.libraryPrimary]: handleMakePrimaryRoute,
  [HOST_MANAGEMENT_PATHS.libraryPrimaryMove]: handleMovePrimaryRoute,
  [NOTE_API_PATHS.notes]: handleSendNotesRoute,
  [NOTE_API_PATHS.notesResults]: handleNoteResultsRoute,
  [OPERATION_API_PATHS.entries]: handleLibraryEntriesRoute,
  [OPERATION_API_PATHS.fileBytes]: handleOperationBytesRoute,
  [OPERATION_API_PATHS.gonePaths]: handleGonePathsRoute,
  [OPERATION_API_PATHS.operations]: handleOperationPageRoute,
  [OPERATION_API_PATHS.primaryRecords]: handlePrimaryRecordsRoute,
};

function findOwnerRoute(requestPath: string): HostRoute | undefined {
  return requestPath.startsWith(`${HOST_MANAGEMENT_PATHS.devices}/`)
    ? handleDeviceChangeRoute
    : OWNER_ROUTES[requestPath];
}

async function dispatchHostRequest(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  const ownerRoute = findOwnerRoute(request.path);
  if (ownerRoute) {
    if (requireOwner(context, request, response)) {
      await ownerRoute(context, request, response);
    }
    return;
  }
  const exactRoute = EXACT_ROUTES[request.path];
  if (exactRoute) {
    await exactRoute(context, request, response);
    return;
  }
  if (await handlePreviewRoute(context, request, response)) {
    return;
  }
  if (await handleOriginalRoute(context, request, response)) {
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
  const requestedApiVersion = readSingleHeader(request.headers, PRISM_HEADERS.apiVersion);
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
    answerBadRequest(response, error);
  }
}
