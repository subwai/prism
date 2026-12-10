import { resetHostOwnership } from '#auth/devices';
import { type LoadedHostIdentity, loadOrCreateHostIdentity } from '#auth/identity';
import {
  createPairingState,
  isPairingWindowOpen,
  openHostPairingWindow,
  type PairingState,
} from '#auth/pairing-window';
import {
  closeHostDatabase,
  HOST_DB_FILE_NAME,
  type HostDatabase,
  openHostDatabase,
} from '#database/open';
import {
  buildLocalHostname,
  buildServiceInstanceLabel,
  collectLocalNetworkAddresses,
  type MdnsServiceRecord,
} from '#discovery/dns-packet';
import { type HostAdvertiser, MdnsAdvertiser } from '#discovery/mdns-advertiser';
import { countActiveOwners, touchPairedDeviceLastSeen } from '#repositories/paired-devices';
import { authorizeHostRequest, handleHostRequest, type HostRouteContext } from '#server/routes';
import { debug } from '@prism/shared';
import { type DeviceRole, Http2SyncServer } from '@prism/sync';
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
  /** Bind address for the HTTP/2 mTLS server. Defaults to `'0.0.0.0'`. */
  host?: string;
  /** Initial display name when initializing a brand-new host identity. */
  name?: string;
  /** Clock override for deterministic expiry and lockout tests. */
  nowMs?: () => number;
  /** Called whenever a first-time setup or reset code is opened. */
  onSetupCode?: (info: { code: string; expiresAtMs: number; role: DeviceRole }) => void;
  /** TCP port (`0` chooses an ephemeral port). Defaults to `8443`. */
  port?: number;
  /** Version string reported in `HostCapabilities`. */
  prismVersion?: string;
  /** Lifetime of the automatic first-time owner setup window in milliseconds. */
  setupWindowTtlMs?: number;
}

function formatOrigin(host: string, port: number): string {
  const formattedHost = host.includes(':') ? `[${host}]` : host;
  return `https://${formattedHost}:${port}`;
}

/**
 * Running standalone Prism Host server. Owns the private SQLite database, the HTTP/2 mTLS server,
 * the active pairing window state, and the optional mDNS advertiser.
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
  private readonly server: Http2SyncServer;
  private closed = false;
  private currentIdentity: LoadedHostIdentity;

  private constructor(options: {
    advertiser: HostAdvertiser | null;
    dataDir: string;
    db: HostDatabase;
    identity: LoadedHostIdentity;
    initialSetupCode: string | null;
    nowMs: () => number;
    pairingState: PairingState;
    server: Http2SyncServer;
  }) {
    this.advertiser = options.advertiser;
    this.dataDir = options.dataDir;
    this.db = options.db;
    this.currentIdentity = options.identity;
    this.initialSetupCode = options.initialSetupCode;
    this.nowMs = options.nowMs;
    this.pairingState = options.pairingState;
    this.server = options.server;
    this.address = options.server.address;
    this.origin = formatOrigin(this.address.host, this.address.port);
  }

  /** Latest persisted host identity (including any library root configured after start). */
  get identity(): LoadedHostIdentity {
    return this.currentIdentity;
  }

  /** Starts a standalone Prism Host bound to `options.host` and `options.port`. */
  static async start(options: PrismHostOptions): Promise<PrismHost> {
    const nowMs = options.nowMs ?? Date.now;
    const dbPath = path.join(options.dataDir, HOST_DB_FILE_NAME);
    const db = openHostDatabase(dbPath);
    const pairingState = createPairingState();

    let identity: LoadedHostIdentity;
    let initialSetupCode: string | null = null;
    let server: Http2SyncServer | null = null;
    let advertiser: HostAdvertiser | null = null;

    try {
      identity = loadOrCreateHostIdentity(db, { name: options.name });

      if (countActiveOwners(db) === 0) {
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
        nowMs,
        onHostStateChanged: () => {
          hostInstance?.refreshAdvertisement();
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

      server = await Http2SyncServer.listen({
        authorize: (info) => authorizeHostRequest(routeContext, info),
        handler: (request, response) => handleHostRequest(routeContext, request, response),
        host: options.host ?? '0.0.0.0',
        identity: {
          certificatePem: identity.certificatePem,
          privateKeyPem: identity.privateKeyPem,
        },
        port: options.port ?? 8443,
      });

      const shouldAnnounce = options.announce !== false;
      if (shouldAnnounce) {
        const initialRecord = buildServiceRecord(
          identity,
          server.address.port,
          pairingState,
          nowMs(),
        );
        advertiser = options.advertiser ?? new MdnsAdvertiser(initialRecord);
        await advertiser.start();
      }

      hostInstance = new PrismHost({
        advertiser,
        dataDir: options.dataDir,
        db,
        identity,
        initialSetupCode,
        nowMs,
        pairingState,
        server,
      });
      log('started %s at %s', identity.name, hostInstance.origin);
      return hostInstance;
    } catch (error) {
      await advertiser?.stop().catch(() => null);
      await server?.close().catch(() => null);
      closeHostDatabase(db);
      throw error;
    }
  }

  /**
   * Local-only ownership reset: revokes all active owners and opens a fresh one-time `owner`
   * setup window without touching any photo files.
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
    return {
      code: result.window.formattedCode,
      expiresAtMs: result.window.expiresAtMs,
      revokedOwnerCount: result.revokedOwnerCount,
    };
  }

  /** Gracefully stops mDNS announcing, closes HTTP/2 sessions, and closes `host.db`. */
  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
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
    const record = buildServiceRecord(
      this.currentIdentity,
      this.address.port,
      this.pairingState,
      this.nowMs(),
    );
    this.advertiser.update(record);
  }
}

function buildServiceRecord(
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

/** Starts a Prism Host instance (convenience helper for CLI entry and in-process Vitest tests). */
export function startPrismHost(options: PrismHostOptions): Promise<PrismHost> {
  return PrismHost.start(options);
}
