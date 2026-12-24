import { type LoadedHostIdentity, loadOrCreateHostIdentity } from '#auth/identity';
import {
  isPairingWindowOpen,
  openHostPairingWindow,
  type PairingState,
} from '#auth/pairing-window';
import { DEFAULT_HOST_BIND } from '#config';
import type { HostLogBuffer } from '#control/log-buffer';
import type { HostDatabase } from '#database/open';
import { collectLocalNetworkAddresses } from '#discovery/local-network';
import { type HostAdvertiser, MdnsAdvertiser } from '#discovery/mdns-advertiser';
import {
  buildLocalHostname,
  buildServiceInstanceLabel,
  type MdnsServiceRecord,
} from '#discovery/mdns-announcement';
import {
  type HostPortMapper,
  type RemoteReachability,
  RouterPortMapper,
} from '#discovery/remote/port-mapper';
import type { HostEventBroadcaster } from '#library/event-broadcaster';
import type { HostLibraryRuntime } from '#library/host-library';
import type { HostFinder } from '#mirror/take-over/tell-old-primary';
import { countActiveOwners } from '#repositories/paired-devices';
import {
  authorizeHostRequest,
  handleHostRequest,
  type HostRouteContext,
} from '#server/routes/router';
import type { KeepAwakeMode } from '#settings';
import { HOST_PRISM_VERSION } from '#version';
import type { SystemSleepGuard } from '@prism/fs-native';
import type { VideoStillOptions } from '@prism/media';
import type { DeviceRole } from '@prism/shared';
import { Http2SyncServer } from '@prism/sync';

export interface PrismHostOptions {
  /** Optional custom sleep-guard factory (for tests); defaults to `preventSystemSleep`. */
  acquireSleepGuard?: (reason: string) => SystemSleepGuard;
  /** Optional custom advertiser (for tests); ignored when `announce` is `false`. */
  advertiser?: HostAdvertiser;
  /** Optional sandbox roots for the folder browser endpoint (Docker or tests). */
  allowedBrowseRoots?: readonly string[];
  /** Whether to announce on the local network via mDNS. Defaults to `true`. */
  announce?: boolean;
  /** Minimum delay between `catalog-changed` NDJSON pushes (default 1000 ms). */
  catalogChangeThrottleMs?: number;
  /** Optional directory for `control.json` (defaults to `dataDir`, keeping `host.db` isolated in `dataDir`). */
  controlDir?: string;
  /** Periodic heartbeat interval for `/control/events` in ms (`0` disables; default 30 s). */
  controlHeartbeatIntervalMs?: number;
  /** Whether to start the loopback control HTTP server on `127.0.0.1:0`. Defaults to `false` (CLI enables it). */
  controlServer?: boolean;
  /** Private SSD directory holding `host.db`, `library-catalog.db`, `thumbnails/`, and `snapshots/`. */
  dataDir: string;
  /** Optional ffmpeg binary configuration for plain-Node video thumbnail extraction. */
  ffmpeg?: VideoStillOptions;
  /** Periodic heartbeat interval for `/api/v1/events` in ms (`0` disables; default 30 s). */
  heartbeatIntervalMs?: number;
  /** Bind address for the HTTP/2 mTLS server. Defaults to `'::'` (falling back to `'0.0.0.0'`). */
  host?: string;
  /** Optional custom finder of hosts on the local network (for tests, which must not use it). */
  hostFinder?: HostFinder;
  /** Force in-process catalog mode instead of spawning `catalog-thread.js` (useful in tests). */
  inProcessCatalog?: boolean;
  /** Sleep-prevention policy (`'off' | 'active' | 'always'`). Defaults to persisted setting or `'active'`. */
  keepAwake?: KeepAwakeMode;
  /** Whether to make every thumbnail in the background. Defaults to the persisted setting or `false`. */
  makeAllThumbnails?: boolean;
  /** How often a mirror looks for changes on its primary, in ms (default 30 s). */
  mirrorCheckIntervalMs?: number;
  name?: string;
  nowMs?: () => number;
  onSetupCode?: (info: { code: string; expiresAtMs: number; role: DeviceRole }) => void;
  /** Optional callback triggered by `POST /control/shutdown`; defaults to `host.close()`. */
  onShutdownRequest?: () => Promise<void> | void;
  /** TCP port (`0` chooses an ephemeral port). Defaults to `8443`. */
  port?: number;
  /** Optional custom port mapper (for tests); ignored when `remoteAccess` is `false`. */
  portMapper?: HostPortMapper;
  prismVersion?: string;
  /** Whether to map a router port once an owner pairs. Defaults to `false` (CLI enables it). */
  remoteAccess?: boolean;
  setupWindowTtlMs?: number;
  /** Interval between scheduled snapshot rebuilds in ms (`0` disables; default 15 min). */
  snapshotIntervalMs?: number;
}

/** Formats a bound bind address and port as an `https://` origin string. */
export function formatHostServerOrigin(host: string, port: number): string {
  const formattedHost = host.includes(':') ? `[${host}]` : host;
  return `https://${formattedHost}:${port}`;
}

function isIpv6UnavailableError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return false;
  }
  const { code } = error as { code?: unknown };
  return code === 'EAFNOSUPPORT' || code === 'EADDRNOTAVAIL';
}

/**
 * Starts the HTTP/2 mTLS server on `bindHost`, falling back from default dual-stack `'::'` to
 * `'0.0.0.0'` on IPv4-only kernels or containers.
 */
export async function listenHostHttp2Server(options: {
  bindHost: string;
  identity: LoadedHostIdentity;
  port: number;
  routeContext: HostRouteContext;
}): Promise<Http2SyncServer> {
  const baseOptions = {
    authorize: (info: { method: string; path: string; peerFingerprint: string | null }) =>
      authorizeHostRequest(options.routeContext, info),
    handler: (
      request: Parameters<typeof handleHostRequest>[1],
      response: Parameters<typeof handleHostRequest>[2],
    ) => handleHostRequest(options.routeContext, request, response),
    identity: {
      certificatePem: options.identity.certificatePem,
      privateKeyPem: options.identity.privateKeyPem,
    },
    port: options.port,
  };

  try {
    return await Http2SyncServer.listen({ ...baseOptions, host: options.bindHost });
  } catch (error) {
    if (options.bindHost === DEFAULT_HOST_BIND && isIpv6UnavailableError(error)) {
      return await Http2SyncServer.listen({ ...baseOptions, host: '0.0.0.0' });
    }
    throw error;
  }
}

/** Builds the mDNS DNS-SD service record advertised on the home network. */
export function buildHostServiceRecord(
  identity: LoadedHostIdentity,
  port: number,
  pairingState: PairingState,
  nowMs: number,
): MdnsServiceRecord {
  const { ipv4Addresses, ipv6Addresses } = collectLocalNetworkAddresses();
  return {
    hostId: identity.hostId,
    hostName: identity.name,
    hostnameLocal: buildLocalHostname(identity.name, identity.hostId),
    instanceName: buildServiceInstanceLabel(identity.name, identity.hostId),
    ipv4Addresses,
    ipv6Addresses,
    pairingOpen: isPairingWindowOpen(pairingState, nowMs),
    port,
    role: identity.role,
    spkiFingerprint: identity.spkiFingerprint,
  };
}

/** Opens the one-time owner setup window on first boot when no owner device is paired yet. */
export function openInitialSetupWindowIfNeeded(
  db: HostDatabase,
  pairingState: PairingState,
  options: PrismHostOptions,
  nowMs: () => number,
): string | null {
  if (countActiveOwners(db) > 0) {
    return null;
  }
  const setupWindow = openHostPairingWindow(pairingState, {
    nowMs: nowMs(),
    role: 'owner',
    ttlMs: options.setupWindowTtlMs,
  });
  options.onSetupCode?.({
    code: setupWindow.formattedCode,
    expiresAtMs: setupWindow.expiresAtMs,
    role: setupWindow.role,
  });
  return setupWindow.formattedCode;
}

/** Creates the optional mDNS advertiser and router port mapper once the HTTP/2 server is bound. */
export function createDiscoveryServices(params: {
  identity: LoadedHostIdentity;
  nowMs: () => number;
  onRemoteAccessChange?: (reachability: RemoteReachability, publicAddress: string | null) => void;
  options: PrismHostOptions;
  pairingState: PairingState;
  port: number;
}): { advertiser: HostAdvertiser | null; portMapper: HostPortMapper | null } {
  const { identity, nowMs, onRemoteAccessChange, options, pairingState, port } = params;
  const advertiser =
    options.announce === false
      ? null
      : (options.advertiser ??
        new MdnsAdvertiser(buildHostServiceRecord(identity, port, pairingState, nowMs()), {
          nowMs,
        }));
  const portMapper =
    options.remoteAccess === true
      ? (options.portMapper ??
        new RouterPortMapper({
          internalPort: port,
          nowMs,
          onChange: onRemoteAccessChange,
        }))
      : null;
  return { advertiser, portMapper };
}

/** Builds the `HostRouteContext` bound to live `PrismHost` callbacks and startup fallbacks. */
export function createHostRouteContext(params: {
  db: HostDatabase;
  events: HostEventBroadcaster;
  getHost: () => {
    configureLibraryRuntime: (updated: LoadedHostIdentity) => Promise<void>;
    identity: LoadedHostIdentity;
    library: HostLibraryRuntime | null;
    publicAddress: string | null;
    recordDeviceSeen: (deviceId: string) => void;
    refreshAfterStateChange: () => void;
    setIdentity: (identity: LoadedHostIdentity) => void;
  } | null;
  getPortMapper: () => HostPortMapper | null;
  initialIdentity: LoadedHostIdentity;
  initialLibrary: HostLibraryRuntime | null;
  logBuffer: HostLogBuffer;
  nowMs: () => number;
  options: PrismHostOptions;
  pairingState: PairingState;
}): HostRouteContext {
  let fallbackIdentity = params.initialIdentity;
  return {
    allowedBrowseRoots: params.options.allowedBrowseRoots,
    dataDir: params.options.dataDir,
    db: params.db,
    events: params.events,
    getHostIdentity: () => params.getHost()?.identity ?? fallbackIdentity,
    getLibraryRuntime: () => {
      // A running host has no library while it opens another, as the first one is closed by then.
      const host = params.getHost();
      return host ? host.library : params.initialLibrary;
    },
    getPublicAddress: () =>
      params.getHost()?.publicAddress ?? params.getPortMapper()?.publicAddress ?? null,
    logBuffer: params.logBuffer,
    nowMs: params.nowMs,
    onHostStateChanged: () => {
      params.getHost()?.refreshAfterStateChange();
    },
    onLibraryConfigured: async (updated) => {
      await params.getHost()?.configureLibraryRuntime(updated);
    },
    pairingState: params.pairingState,
    prismVersion: params.options.prismVersion ?? HOST_PRISM_VERSION,
    recordDeviceSeen: (deviceId) => {
      params.getHost()?.recordDeviceSeen(deviceId);
    },
    refreshHostIdentity: () => {
      const reloaded = loadOrCreateHostIdentity(params.db);
      params.getHost()?.setIdentity(reloaded);
      fallbackIdentity = reloaded;
      return reloaded;
    },
  };
}
