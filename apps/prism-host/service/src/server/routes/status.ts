import { authorizeRequestDevice } from '#auth/devices';
import type { LoadedHostIdentity } from '#auth/identity';
import { isPairingWindowOpen } from '#auth/pairing-window';
import { collectLocalNetworkAddresses } from '#discovery/local-network';
import { isLibraryFolderOnline, readHostDiskSpace } from '#disk/path-safety';
import type { HostLibraryRuntime } from '#library/host-library';
import { countActivePairedDevices } from '#repositories/paired-devices';
import type { HostRouteContext } from '#server/routes/router';
import { IDLE_ACTIVITY } from '@prism/shared';
import {
  API_VERSION_HEADERS,
  CHANGE_FORMAT_VERSION,
  checkVersionCompatibility,
  ClientCapabilitiesSchema,
  HOST_API_VERSION,
  type HostActivity,
  type HostCapabilities,
  type HostEvent,
  type HostStatus,
  READABLE_NOTE_FORMATS,
  SNAPSHOT_FORMAT_VERSION,
  type SyncServerRequest,
  type SyncServerResponse,
} from '@prism/sync';

export function idleHostActivity(connectedClients: number, nowMs: number): HostActivity {
  return {
    connectedClients,
    details: null,
    jobs: IDLE_ACTIVITY.jobs,
    lastCheck: null,
    offline: true,
    packedThumbnails: null,
    snapshotBuilding: false,
    updatedMs: nowMs,
    waitingForLaunchCheck: false,
    walk: null,
  };
}

/**
 * Builds the live `HostCapabilities` document advertised to clients. Only a primary takes notes,
 * so only a primary names the note formats it reads; a client sends notes to no other host.
 */
export function buildHostCapabilities(
  identity: LoadedHostIdentity,
  prismVersion: string,
  runtime: Pick<HostLibraryRuntime, 'catalogEpoch' | 'migrations'> | null = null,
): HostCapabilities {
  return {
    apiVersions: [HOST_API_VERSION],
    catalogEpoch: runtime?.catalogEpoch ?? null,
    catalogMigrations: runtime ? [...runtime.migrations] : [],
    changeFormats: [CHANGE_FORMAT_VERSION],
    hostRole: identity.role,
    libraryId: identity.libraryId,
    noteFormats: identity.role === 'primary' ? [...READABLE_NOTE_FORMATS] : [],
    prismVersion,
    snapshotFormats: [SNAPSHOT_FORMAT_VERSION],
  };
}

/** The host's capabilities as it tells the device that sent `request`, with that device's role. */
function capabilitiesForDevice(
  context: HostRouteContext,
  request: SyncServerRequest,
): HostCapabilities {
  const authorization = authorizeRequestDevice(context.db, request.peerFingerprint);
  return {
    ...buildHostCapabilities(
      context.getHostIdentity(),
      context.prismVersion,
      context.getLibraryRuntime(),
    ),
    deviceRole: authorization.kind === 'authorized' ? authorization.device.role : undefined,
  };
}

/** Handles `GET` and `POST /api/v1/capabilities`. */
export async function handleCapabilitiesRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  const runtime = context.getLibraryRuntime();
  if (runtime) {
    await runtime.readCatalogMeta();
  }
  const capabilities = capabilitiesForDevice(context, request);
  if (request.method === 'GET') {
    response.sendJson(200, capabilities, API_VERSION_HEADERS);
    return;
  }
  if (request.method === 'POST') {
    const clientCapabilities = await request.readJson(ClientCapabilitiesSchema);
    response.sendJson(
      200,
      {
        capabilities,
        compatibility: checkVersionCompatibility(clientCapabilities, capabilities),
      },
      API_VERSION_HEADERS,
    );
    return;
  }
  response.sendError(405, 'Method not allowed.');
}

/** Handles `GET /api/v1/status`. */
export async function handleStatusRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  if (request.method !== 'GET') {
    response.sendError(405, 'Method not allowed.');
    return;
  }
  const identity = context.getHostIdentity();
  const runtime = context.getLibraryRuntime();
  const [meta, libraryOnline, diskSpace] = await Promise.all([
    runtime ? runtime.readCatalogMeta() : Promise.resolve(null),
    runtime ? runtime.checkOnline() : isLibraryFolderOnline(identity.libraryRootPath),
    readHostDiskSpace(identity.libraryRootPath ?? context.dataDir),
  ]);
  const status: HostStatus = {
    capabilities: capabilitiesForDevice(context, request),
    catalogEpoch: meta?.epoch ?? runtime?.catalogEpoch ?? null,
    diskSpace,
    hostId: identity.hostId,
    lanMacAddress: context.getLanMacAddress
      ? context.getLanMacAddress()
      : collectLocalNetworkAddresses().lanMacAddress,
    latestChangeNumber: meta?.changeNumber ?? runtime?.latestChangeNumber ?? 0,
    libraryId: identity.libraryId,
    libraryOnline,
    name: identity.name,
    pairedDeviceCount: countActivePairedDevices(context.db),
    pairingOpen: isPairingWindowOpen(context.pairingState, context.nowMs()),
    publicAddress: context.getPublicAddress(),
    role: identity.role,
  };
  response.sendJson(200, status, API_VERSION_HEADERS);
}

/** Handles `GET /api/v1/activity`. */
export function handleActivityRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): void {
  if (request.method !== 'GET') {
    response.sendError(405, 'Method not allowed.');
    return;
  }
  const runtime = context.getLibraryRuntime();
  const activity = runtime
    ? runtime.currentActivity()
    : idleHostActivity(context.events.connectedClients, context.nowMs());
  response.sendJson(200, activity, API_VERSION_HEADERS);
}

/** Handles `GET /api/v1/events` as a live NDJSON push stream. */
export async function handleEventsRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  if (request.method !== 'GET') {
    response.sendError(405, 'Method not allowed.');
    return;
  }
  const sink = response.openEventStream(API_VERSION_HEADERS);
  const runtime = context.getLibraryRuntime();
  const initialEvents: HostEvent[] = [];
  if (runtime) {
    initialEvents.push(
      {
        kind: 'library-status',
        libraryId: runtime.libraryId,
        online: runtime.isOnline,
      },
      {
        activity: runtime.currentActivity(),
        kind: 'activity',
      },
    );
  }
  await context.events.subscribe(sink, initialEvents);
}
