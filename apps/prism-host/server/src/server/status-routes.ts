import type { LoadedHostIdentity } from '#auth/identity';
import { isPairingWindowOpen } from '#auth/pairing-window';
import { collectLocalNetworkAddresses } from '#discovery/local-network';
import { isLibraryFolderOnline, readHostDiskSpace } from '#disk/path-safety';
import type { HostLibraryRuntime } from '#library/host-library';
import { countActivePairedDevices } from '#repositories/paired-devices';
import type { HostRouteContext } from '#server/routes';
import { IDLE_ACTIVITY } from '@prism/shared';
import {
  CHANGE_FORMAT_VERSION,
  checkVersionCompatibility,
  ClientCapabilitiesSchema,
  HOST_API_VERSION,
  type HostActivity,
  type HostCapabilities,
  type HostEvent,
  type HostStatus,
  PRISM_HEADERS,
  READABLE_NOTE_FORMATS,
  SNAPSHOT_FORMAT_VERSION,
  type SyncServerRequest,
  type SyncServerResponse,
} from '@prism/sync';

const API_VERSION_HEADERS = {
  [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION),
};

function sendJson(response: SyncServerResponse, status: number, body: unknown): void {
  response.sendJson(status, body, API_VERSION_HEADERS);
}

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
  const capabilities = buildHostCapabilities(
    context.getHostIdentity(),
    context.prismVersion,
    runtime,
  );
  if (request.method === 'GET') {
    sendJson(response, 200, capabilities);
    return;
  }
  if (request.method === 'POST') {
    const clientCapabilities = await request.readJson(ClientCapabilitiesSchema);
    sendJson(response, 200, {
      capabilities,
      compatibility: checkVersionCompatibility(clientCapabilities, capabilities),
    });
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
    capabilities: buildHostCapabilities(identity, context.prismVersion, runtime),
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
  sendJson(response, 200, status);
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
  sendJson(response, 200, activity);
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
