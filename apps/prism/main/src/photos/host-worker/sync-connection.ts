import { buildClientCapabilities, type HostWorkerConfig } from '#photos/host-config';
import { hostOrigins } from '#photos/host-origins';
import type { HostCatalogStore } from '#photos/host-worker/catalog-store';
import type { CatalogSyncUpdate } from '#photos/host-worker/catalog-sync';
import { type Activity, IDLE_ACTIVITY } from '@prism/shared';
import {
  API_VERSION_HEADERS,
  checkVersionCompatibility,
  type EditingRoles,
  HOST_API_PATHS,
  type HostActivity,
  type HostCapabilities,
  HostCapabilitiesSchema,
  type HostEvent,
  HostEventSchema,
  Http2SyncClient,
  NOTE_FORMAT_VERSION,
  type SyncTransportClient,
  SyncTransportError,
} from '@prism/sync';
import { readFile } from 'node:fs/promises';

/** Client TLS certificate and private key loaded read-only from `device-identity.json`. */
export interface ClientTlsIdentity {
  certificatePem: string;
  privateKeyPem: string;
}

/** Injectable connector used by `HostSyncClient` (defaults to `Http2SyncClient.connect`). */
export type HostClientConnector = (options: {
  clientIdentity: ClientTlsIdentity;
  connectTimeoutMs: number;
  expectedHostFingerprint: string;
  origin: string;
  signal: AbortSignal;
}) => Promise<SyncTransportClient>;

/** High-level connection and compatibility state of the host sync loop. */
export type HostSyncStatus =
  | { kind: 'connecting' }
  | { kind: 'online' }
  | { kind: 'offline'; reason: string }
  | { kind: 'incompatible'; reason: string }
  | { kind: 'readOnlyNewer'; reason: string };

/** Whether two statuses say the same, for the same reason. */
export function isSameStatus(left: HostSyncStatus, right: HostSyncStatus): boolean {
  const leftReason = 'reason' in left ? left.reason : undefined;
  const rightReason = 'reason' in right ? right.reason : undefined;
  return left.kind === right.kind && leftReason === rightReason;
}

/** Whether the host and this Mac have the roles in `after` that they had before. */
export function hasSameRoles(before: EditingRoles | null, after: EditingRoles): boolean {
  return before?.deviceRole === after.deviceRole && before?.hostRole === after.hostRole;
}

/** Options for creating a `HostSyncClient`. */
export interface HostSyncClientOptions {
  catalogStore: HostCatalogStore;
  /** Optional preloaded TLS identity (for unit tests); otherwise read from `config.identityFile`. */
  clientIdentity?: ClientTlsIdentity;
  config: HostWorkerConfig;
  connect?: HostClientConnector;
  connectTimeoutMs?: number;
  initialBackoffMs?: number;
  maxBackoffMs?: number;
  /** Called whenever a snapshot restore or catch-up updates the local catalog. */
  onCatalogUpdated: (update: CatalogSyncUpdate) => Promise<void> | void;
  /** Called if migrating an older snapshot upgrades its schema before swap. */
  onUpgrading?: () => void;
  requestTimeoutMs?: number;
}

/** Raised when a host's protocol/format version or library ID cannot be synced safely. */
export class IncompatibleHostError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IncompatibleHostError';
  }
}

/** Reads this computer's client TLS certificate and key from `identityFile`. */
export async function readClientIdentityFile(identityFile: string): Promise<ClientTlsIdentity> {
  const raw = await readFile(identityFile, 'utf8');
  const parsed = JSON.parse(raw) as { certificatePem?: unknown; privateKeyPem?: unknown };
  if (
    typeof parsed.certificatePem !== 'string' ||
    parsed.certificatePem.length === 0 ||
    typeof parsed.privateKeyPem !== 'string' ||
    parsed.privateKeyPem.length === 0
  ) {
    throw new Error('Client TLS identity file is missing certificate or private key.');
  }
  return {
    certificatePem: parsed.certificatePem,
    privateKeyPem: parsed.privateKeyPem,
  };
}

/** Default pinned-mTLS HTTP/2 connector for `host-worker`'s dedicated host connection. */
export function defaultHostConnector(options: {
  clientIdentity: ClientTlsIdentity;
  connectTimeoutMs: number;
  expectedHostFingerprint: string;
  origin: string;
  signal: AbortSignal;
}): Promise<SyncTransportClient> {
  return Http2SyncClient.connect({
    clientIdentity: options.clientIdentity,
    connectTimeoutMs: options.connectTimeoutMs,
    mode: { expectedHostFingerprint: options.expectedHostFingerprint, kind: 'pinned' },
    origin: options.origin,
    signal: options.signal,
  });
}

/** Connects to the first reachable host origin in priority order (local -> custom -> public). */
export async function connectToHostOrigins(params: {
  clientIdentity: ClientTlsIdentity;
  config: Pick<HostWorkerConfig, 'addresses' | 'displayName' | 'fingerprint' | 'port'>;
  connect: HostClientConnector;
  connectTimeoutMs: number;
  signal: AbortSignal;
}): Promise<SyncTransportClient> {
  const { clientIdentity, config, connect, connectTimeoutMs, signal } = params;
  const origins = hostOrigins(config);
  if (origins.length === 0) {
    throw new Error(`No network address saved for host "${config.displayName}".`);
  }

  let pinError: SyncTransportError | null = null;
  let lastError: unknown = null;

  for (const origin of origins) {
    if (signal.aborted) {
      throw new SyncTransportError('aborted', 'Host sync stopped.');
    }
    try {
      return await connect({
        clientIdentity,
        connectTimeoutMs,
        expectedHostFingerprint: config.fingerprint,
        origin,
        signal,
      });
    } catch (error) {
      if (error instanceof SyncTransportError && error.code === 'aborted') {
        throw error;
      }
      if (error instanceof SyncTransportError && error.code === 'pin-mismatch') {
        pinError = error;
      }
      lastError = error;
    }
  }

  throw pinError ?? lastError ?? new Error(`Could not connect to host "${config.displayName}".`);
}

/** Fetches host capabilities and verifies API/snapshot/change compatibility without guessing. */
export async function verifyHostCapabilities(params: {
  client: SyncTransportClient;
  config: Pick<HostWorkerConfig, 'libraryId' | 'prismVersion'>;
  requestTimeoutMs: number;
  signal: AbortSignal;
}): Promise<HostCapabilities> {
  const { client, config, requestTimeoutMs, signal } = params;
  const { body: capabilities } = await client.requestJson({
    headers: API_VERSION_HEADERS,
    method: 'GET',
    path: HOST_API_PATHS.capabilities,
    schema: HostCapabilitiesSchema,
    signal,
    timeoutMs: requestTimeoutMs,
  });
  const compatibility = checkVersionCompatibility(
    buildClientCapabilities(config.prismVersion),
    capabilities,
  );
  if (compatibility.kind !== 'compatible') {
    throw new IncompatibleHostError(compatibility.reason);
  }
  if (capabilities.libraryId !== null && capabilities.libraryId !== config.libraryId) {
    throw new IncompatibleHostError(
      `Host is serving library "${capabilities.libraryId}", expected "${config.libraryId}".`,
    );
  }
  return capabilities;
}

/**
 * Whether a host that said it supports `capabilities` takes this Mac's notes: it is the library's
 * primary and reads the note format this build writes.
 */
export function hostTakesNotes(capabilities: HostCapabilities | null): boolean {
  return (
    capabilities?.hostRole === 'primary' && capabilities.noteFormats.includes(NOTE_FORMAT_VERSION)
  );
}

/** Combines remote host activity with local view/tree rebuild activity for the status bar. */
export function mapHostActivity(
  hostActivity: HostActivity | null,
  localActivity: { rebuildingTree: boolean; rebuildingViews: boolean },
  offline: boolean,
): Activity {
  if (!hostActivity) {
    return {
      ...IDLE_ACTIVITY,
      offline,
      rebuildingTree: localActivity.rebuildingTree,
      rebuildingViews: localActivity.rebuildingViews,
    };
  }
  return {
    details: hostActivity.details,
    forgettingDetails: null,
    jobs: hostActivity.jobs,
    lastCheck: hostActivity.lastCheck,
    offline: offline || hostActivity.offline,
    otherHost: null,
    outbox: null,
    pinned: null,
    readOnlyReason: null,
    rebuildingTree: localActivity.rebuildingTree,
    rebuildingViews: localActivity.rebuildingViews,
    unsavedEntries: 0,
    waitingForLaunchCheck: hostActivity.waitingForLaunchCheck,
    walk: hostActivity.walk,
  };
}

/** Opens the host's NDJSON live-event stream and returns the async iterable of parsed events. */
export function openHostEventStream(params: {
  client: SyncTransportClient;
  requestTimeoutMs: number;
  signal: AbortSignal;
}): Promise<AsyncIterable<HostEvent>> {
  const { client, requestTimeoutMs, signal } = params;
  return client.subscribeEvents({
    headers: API_VERSION_HEADERS,
    path: HOST_API_PATHS.events,
    schema: HostEventSchema,
    signal,
    timeoutMs: requestTimeoutMs,
  });
}

/** Sleeps up to `delayMs`, resolving early if `signal` aborts or `registerWake` is invoked. */
export function waitWithBackoff(params: {
  delayMs: number;
  registerWake: (wake: (() => void) | null) => void;
  signal: AbortSignal;
}): Promise<void> {
  const { delayMs, registerWake, signal } = params;
  if (signal.aborted) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      finish();
    }, delayMs);
    timer.unref();
    function finish(): void {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      registerWake(null);
      resolve();
    }
    registerWake(finish);
    signal.addEventListener('abort', finish, { once: true });
  });
}
