import { resetHostOwnership } from '#auth/devices';
import { type LoadedHostIdentity, loadOrCreateHostIdentity } from '#auth/identity';
import { createPairingState, openHostPairingWindow, type PairingState } from '#auth/pairing-window';
import { DEFAULT_HOST_BIND } from '#config';
import {
  closeHostDatabase,
  HOST_DB_FILE_NAME,
  type HostDatabase,
  openHostDatabase,
} from '#database/open';
import { type HostAdvertiser, MdnsAdvertiser } from '#discovery/mdns-advertiser';
import {
  type HostPortMapper,
  type RemoteReachability,
  RouterPortMapper,
} from '#discovery/remote/port-mapper';
import { countActiveOwners, touchPairedDeviceLastSeen } from '#repositories/paired-devices';
import {
  buildHostServiceRecord,
  formatHostServerOrigin,
  listenHostHttp2Server,
} from '#server/host-server-helpers';
import type { HostRouteContext } from '#server/routes';
import { debug, errorMessage } from '@prism/shared';
import type { DeviceRole, Http2SyncServer } from '@prism/sync';
import path from 'node:path';

const log = debug('host:server');

/** Default Prism version string advertised when no build-time version override is injected. */
const DEFAULT_PRISM_VERSION = '0.20.3';
/** Minimum interval between `last_seen_at_ms` SQLite updates for the same device. */
const LAST_SEEN_THROTTLE_MS = 60_000;

export interface PrismHostOptions {
  /** Optional custom advertiser (for tests); ignored when `announce` is `false`. */
  advertiser?: HostAdvertiser;
  /** Optional sandbox roots for the folder browser endpoint (Docker or tests). */
  allowedBrowseRoots?: readonly string[];
  /** Whether to announce on the local network via mDNS. Defaults to `true`. */
  announce?: boolean;
  /** Private SSD directory holding `host.db`. */
  dataDir: string;
  /** Bind address for the HTTP/2 mTLS server. Defaults to `'::'` (falling back to `'0.0.0.0'`). */
  host?: string;
  name?: string;
  nowMs?: () => number;
  onSetupCode?: (info: { code: string; expiresAtMs: number; role: DeviceRole }) => void;
  /** TCP port (`0` chooses an ephemeral port). Defaults to `8443`. */
  port?: number;
  /** Optional custom port mapper (for tests); ignored when `remoteAccess` is `false`. */
  portMapper?: HostPortMapper;
  prismVersion?: string;
  /** Whether to map a router port once an owner pairs. Defaults to `false` (CLI enables it). */
  remoteAccess?: boolean;
  setupWindowTtlMs?: number;
}

/**
 * Running standalone Prism Host server. Owns the private SQLite database, the HTTP/2 mTLS server,
 * the active pairing window state, the optional mDNS advertiser, and the optional router port mapper.
 */
export class PrismHost {
  readonly address: { host: string; port: number };
  readonly dataDir: string;
  readonly initialSetupCode: string | null;
  readonly origin: string;

  private readonly advertiser: HostAdvertiser | null;
  private readonly db: HostDatabase;
  private readonly lastSeenWrittenAtMs = new Map<string, number>();
  private readonly nowMs: () => number;
  private readonly pairingState: PairingState;
  private readonly portMapper: HostPortMapper | null;
  private readonly server: Http2SyncServer;
  private closed = false;
  private currentIdentity: LoadedHostIdentity;
  private remoteAccessSyncPromise: Promise<void> = Promise.resolve();

  private constructor(options: {
    advertiser: HostAdvertiser | null;
    dataDir: string;
    db: HostDatabase;
    identity: LoadedHostIdentity;
    initialSetupCode: string | null;
    nowMs: () => number;
    pairingState: PairingState;
    portMapper: HostPortMapper | null;
    server: Http2SyncServer;
  }) {
    this.advertiser = options.advertiser;
    this.dataDir = options.dataDir;
    this.db = options.db;
    this.currentIdentity = options.identity;
    this.initialSetupCode = options.initialSetupCode;
    this.nowMs = options.nowMs;
    this.pairingState = options.pairingState;
    this.portMapper = options.portMapper;
    this.server = options.server;
    this.address = options.server.address;
    this.origin = formatHostServerOrigin(this.address.host, this.address.port);
  }

  /** Latest persisted host identity (including any library root configured after start). */
  get identity(): LoadedHostIdentity {
    return this.currentIdentity;
  }

  /** Learned public IPv4/IPv6 address advertised to paired clients, or `null` when unavailable. */
  get publicAddress(): string | null {
    return this.portMapper?.publicAddress ?? null;
  }

  /** Current remote-access router port mapping and reachability status. */
  get remoteReachability(): RemoteReachability {
    return this.portMapper?.reachability ?? { kind: 'disabled' };
  }

  /** Waits for any in-flight remote-access sync triggered by pairing or ownership reset. */
  waitForRemoteAccessSync(): Promise<void> {
    return this.remoteAccessSyncPromise;
  }

  /** Starts a standalone Prism Host bound to `options.host` and `options.port`. */
  static async start(options: PrismHostOptions): Promise<PrismHost> {
    const nowMs = options.nowMs ?? Date.now;
    const db = openHostDatabase(path.join(options.dataDir, HOST_DB_FILE_NAME));
    const pairingState = createPairingState();

    let identity: LoadedHostIdentity;
    let initialSetupCode: string | null = null;
    let server: Http2SyncServer | null = null;
    let advertiser: HostAdvertiser | null = null;
    let portMapper: HostPortMapper | null = null;

    try {
      identity = loadOrCreateHostIdentity(db, { name: options.name });
      const hasInitialOwner = countActiveOwners(db) > 0;
      if (!hasInitialOwner) {
        const setupWindow = openHostPairingWindow(pairingState, {
          nowMs: nowMs(),
          role: 'owner',
          ttlMs: options.setupWindowTtlMs,
        });
        initialSetupCode = setupWindow.formattedCode;
        options.onSetupCode?.({
          code: setupWindow.formattedCode,
          expiresAtMs: setupWindow.expiresAtMs,
          role: setupWindow.role,
        });
      }

      let hostInstance: PrismHost | null = null;
      const routeContext: HostRouteContext = {
        allowedBrowseRoots: options.allowedBrowseRoots,
        dataDir: options.dataDir,
        db,
        getHostIdentity: () => hostInstance?.currentIdentity ?? identity,
        getPublicAddress: () => hostInstance?.publicAddress ?? portMapper?.publicAddress ?? null,
        nowMs,
        onHostStateChanged: () => {
          hostInstance?.refreshAdvertisement();
          hostInstance?.syncRemoteAccess();
        },
        pairingState,
        prismVersion: options.prismVersion ?? DEFAULT_PRISM_VERSION,
        recordDeviceSeen: (deviceId) => {
          hostInstance?.recordDeviceSeen(deviceId);
        },
        refreshHostIdentity: () => {
          const reloaded = loadOrCreateHostIdentity(db);
          if (hostInstance) {
            hostInstance.currentIdentity = reloaded;
          }
          identity = reloaded;
          return reloaded;
        },
      };

      server = await listenHostHttp2Server({
        bindHost: options.host ?? DEFAULT_HOST_BIND,
        identity,
        port: options.port ?? 8443,
        routeContext,
      });

      if (options.announce !== false) {
        const record = buildHostServiceRecord(identity, server.address.port, pairingState, nowMs());
        advertiser = options.advertiser ?? new MdnsAdvertiser(record);
        await advertiser.start();
      }

      if (options.remoteAccess === true) {
        portMapper =
          options.portMapper ?? new RouterPortMapper({ internalPort: server.address.port, nowMs });
        // Security invariant: never open an outside router port until at least one owner exists.
        await portMapper.syncOwnerState(hasInitialOwner);
      }

      hostInstance = new PrismHost({
        advertiser,
        dataDir: options.dataDir,
        db,
        identity,
        initialSetupCode,
        nowMs,
        pairingState,
        portMapper,
        server,
      });
      log('started %s at %s', identity.name, hostInstance.origin);
      return hostInstance;
    } catch (error) {
      await portMapper?.stop().catch(() => null);
      await advertiser?.stop().catch(() => null);
      await server?.close().catch(() => null);
      closeHostDatabase(db);
      throw error;
    }
  }

  /**
   * Local-only ownership reset: revokes all active owners, removes any open router port mapping,
   * and opens a fresh one-time `owner` setup window without touching any photo files.
   */
  resetOwnership(ttlMs?: number): {
    code: string;
    expiresAtMs: number;
    revokedOwnerCount: number;
  } {
    const result = resetHostOwnership(this.db, this.pairingState, {
      nowMs: this.nowMs(),
      ttlMs,
    });
    this.refreshAdvertisement();
    this.syncRemoteAccess();
    return {
      code: result.window.formattedCode,
      expiresAtMs: result.window.expiresAtMs,
      revokedOwnerCount: result.revokedOwnerCount,
    };
  }

  /** Gracefully stops remote port mapping, mDNS announcing, HTTP/2 sessions, and `host.db`. */
  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    await this.portMapper?.stop().catch(() => null);
    await this.advertiser?.stop().catch(() => null);
    await this.server.close();
    closeHostDatabase(this.db);
    log('stopped %s', this.currentIdentity.name);
  }

  private recordDeviceSeen(deviceId: string): void {
    const now = this.nowMs();
    const lastWritten = this.lastSeenWrittenAtMs.get(deviceId);
    if (lastWritten !== undefined && now - lastWritten < LAST_SEEN_THROTTLE_MS) {
      return;
    }
    this.lastSeenWrittenAtMs.set(deviceId, now);
    touchPairedDeviceLastSeen(this.db, deviceId, now);
  }

  private refreshAdvertisement(): void {
    if (!this.advertiser || this.closed) {
      return;
    }
    this.advertiser.update(
      buildHostServiceRecord(
        this.currentIdentity,
        this.address.port,
        this.pairingState,
        this.nowMs(),
      ),
    );
  }

  private syncRemoteAccess(): void {
    if (!this.portMapper || this.closed) {
      return;
    }
    const hasOwner = countActiveOwners(this.db) > 0;
    this.remoteAccessSyncPromise = this.portMapper
      .syncOwnerState(hasOwner)
      .catch((error: unknown) => {
        log('remote access sync error: %s', errorMessage(error));
      });
  }
}

/** Starts a Prism Host instance (convenience helper for CLI entry and in-process Vitest tests). */
export function startPrismHost(options: PrismHostOptions): Promise<PrismHost> {
  return PrismHost.start(options);
}
