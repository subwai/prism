import { resetHostOwnership } from '#auth/devices';
import { type LoadedHostIdentity, loadOrCreateHostIdentity } from '#auth/identity';
import { createPairingState } from '#auth/pairing-window';
import { removeSetupCodeFile, updateSetupCodeFile } from '#auth/setup-code-file';
import { DEFAULT_HOST_BIND } from '#config';
import { closeHostDatabase, HOST_DB_FILE_NAME, openHostDatabase } from '#database/open';
import type { HostAdvertiser } from '#discovery/mdns-advertiser';
import type { HostPortMapper, RemoteReachability } from '#discovery/remote/port-mapper';
import { HostEventBroadcaster } from '#library/event-broadcaster';
import type { HostLibraryRuntime } from '#library/host-library';
import { countActiveOwners, touchPairedDeviceLastSeen } from '#repositories/paired-devices';
import {
  buildHostServiceRecord,
  createDiscoveryServices,
  createHostRouteContext,
  formatHostServerOrigin,
  listenHostHttp2Server,
  openInitialSetupWindowIfNeeded,
  type PrismHostOptions,
} from '#server/host-server-helpers';
import {
  needsNewLibraryRuntime,
  openStartupLibraryRuntime,
  type PrismHostDependencies,
  stopServerResources,
  switchHostLibraryRuntime,
} from '#server/library-lifecycle';
import { debug, errorMessage, OneAfterAnother } from '@prism/shared';
import type { Http2SyncServer } from '@prism/sync';
import path from 'node:path';

export type { PrismHostOptions } from '#server/host-server-helpers';

const log = debug('host:server');
const LAST_SEEN_THROTTLE_MS = 60_000;

/**
 * Running standalone Prism Host server. Owns `host.db`, the HTTP/2 mTLS server, pairing state,
 * optional mDNS and router port mapping, live events, and the read-only library runtime.
 */
export class PrismHost {
  readonly address: { host: string; port: number };
  readonly dataDir: string;
  readonly initialSetupCode: string | null;
  readonly origin: string;

  private readonly deps: PrismHostDependencies;
  private readonly lastSeenWrittenAtMs = new Map<string, number>();
  private readonly librarySwitchQueue = new OneAfterAnother();
  private closed = false;
  private currentIdentity: LoadedHostIdentity;
  private libraryRuntime: HostLibraryRuntime | null;
  private remoteAccessSyncPromise: Promise<void> = Promise.resolve();

  private constructor(deps: PrismHostDependencies) {
    this.deps = deps;
    this.dataDir = deps.options.dataDir;
    this.currentIdentity = deps.identity;
    this.initialSetupCode = deps.initialSetupCode;
    this.libraryRuntime = deps.libraryRuntime;
    this.address = deps.server.address;
    this.origin = formatHostServerOrigin(this.address.host, this.address.port);
  }

  get identity(): LoadedHostIdentity {
    return this.currentIdentity;
  }

  get library(): HostLibraryRuntime | null {
    return this.libraryRuntime;
  }

  get publicAddress(): string | null {
    return this.deps.portMapper?.publicAddress ?? null;
  }

  get remoteReachability(): RemoteReachability {
    return this.deps.portMapper?.reachability ?? { kind: 'disabled' };
  }

  waitForRemoteAccessSync(): Promise<void> {
    return this.remoteAccessSyncPromise;
  }

  /** Starts a standalone Prism Host bound to `options.host` and `options.port`. */
  static async start(options: PrismHostOptions): Promise<PrismHost> {
    const nowMs = options.nowMs ?? Date.now;
    const db = openHostDatabase(path.join(options.dataDir, HOST_DB_FILE_NAME));
    const pairingState = createPairingState();

    let hostInstance: PrismHost | null = null;
    let server: Http2SyncServer | null = null;
    let advertiser: HostAdvertiser | null = null;
    let portMapper: HostPortMapper | null = null;
    let libraryRuntime: HostLibraryRuntime | null = null;

    const events = new HostEventBroadcaster({
      catalogChangeThrottleMs: options.catalogChangeThrottleMs,
      heartbeatIntervalMs: options.heartbeatIntervalMs,
      nowMs,
      onClientCountChanged: () => {
        hostInstance?.libraryRuntime?.emitActivity();
      },
    });

    try {
      const loadedIdentity = loadOrCreateHostIdentity(db, { name: options.name });
      const initialSetupCode = openInitialSetupWindowIfNeeded(db, pairingState, options, nowMs);
      const startup = await openStartupLibraryRuntime({
        db,
        events,
        identity: loadedIdentity,
        nowMs,
        options,
      });
      const { identity } = startup;
      libraryRuntime = startup.runtime;

      const routeContext = createHostRouteContext({
        db,
        events,
        getHost: () => hostInstance?.routeAdapter() ?? null,
        getPortMapper: () => portMapper,
        initialIdentity: identity,
        initialLibrary: libraryRuntime,
        nowMs,
        options,
        pairingState,
      });

      server = await listenHostHttp2Server({
        bindHost: options.host ?? DEFAULT_HOST_BIND,
        identity,
        port: options.port ?? 8443,
        routeContext,
      });
      ({ advertiser, portMapper } = createDiscoveryServices({
        identity,
        nowMs,
        options,
        pairingState,
        port: server.address.port,
      }));

      hostInstance = new PrismHost({
        advertiser,
        db,
        events,
        identity,
        initialSetupCode,
        libraryRuntime,
        nowMs,
        options,
        pairingState,
        portMapper,
        server,
      });

      if (advertiser) {
        await advertiser.start();
        hostInstance.refreshAdvertisement();
      }
      if (portMapper) {
        hostInstance.syncRemoteAccess();
        await hostInstance.waitForRemoteAccessSync();
      }
      updateSetupCodeFile(hostInstance.deps, identity);
      log('started %s at %s', identity.name, hostInstance.origin);
      return hostInstance;
    } catch (error) {
      await stopServerResources({ advertiser, events, libraryRuntime, portMapper, server });
      closeHostDatabase(db);
      throw error;
    }
  }

  /** Local-only ownership reset: revokes all owners and opens a fresh one-time setup window. */
  resetOwnership(ttlMs?: number): {
    code: string;
    expiresAtMs: number;
    revokedOwnerCount: number;
  } {
    const result = resetHostOwnership(this.deps.db, this.deps.pairingState, {
      nowMs: this.deps.nowMs(),
      ttlMs,
    });
    this.refreshState();
    return {
      code: result.window.formattedCode,
      expiresAtMs: result.window.expiresAtMs,
      revokedOwnerCount: result.revokedOwnerCount,
    };
  }

  /** Gracefully stops live events, port mapping, mDNS, HTTP/2 sessions, library runtime, and `host.db`. */
  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    removeSetupCodeFile(this.dataDir);
    await stopServerResources({
      advertiser: this.deps.advertiser,
      events: this.deps.events,
      libraryRuntime: null,
      portMapper: this.deps.portMapper,
      server: this.deps.server,
    });
    await this.librarySwitchQueue
      .run(async () => {
        const runtime = this.libraryRuntime;
        this.libraryRuntime = null;
        await runtime?.close().catch(() => null);
      })
      .catch(() => null);
    closeHostDatabase(this.deps.db);
    log('stopped %s', this.currentIdentity.name);
  }

  // oxlint-disable-next-line no-unused-private-class-members -- Called on the new instance from static start().
  private routeAdapter() {
    return {
      configureLibraryRuntime: (updated: LoadedHostIdentity) =>
        this.configureLibraryRuntime(updated),
      identity: this.currentIdentity,
      library: this.libraryRuntime,
      publicAddress: this.publicAddress,
      recordDeviceSeen: (deviceId: string) => {
        this.recordDeviceSeen(deviceId);
      },
      refreshAfterStateChange: () => {
        this.refreshState();
      },
      setIdentity: (reloaded: LoadedHostIdentity) => {
        this.currentIdentity = reloaded;
      },
    };
  }

  private configureLibraryRuntime(updated: LoadedHostIdentity): Promise<void> {
    return this.librarySwitchQueue.run(async () => {
      if (this.closed || !needsNewLibraryRuntime(this.libraryRuntime, updated)) {
        return;
      }
      const previous = this.libraryRuntime;
      this.libraryRuntime = null;
      this.libraryRuntime = await switchHostLibraryRuntime({
        db: this.deps.db,
        events: this.deps.events,
        isClosed: () => this.closed,
        nowMs: this.deps.nowMs,
        options: this.deps.options,
        previous,
        updated,
      });
    });
  }

  private recordDeviceSeen(deviceId: string): void {
    const now = this.deps.nowMs();
    const lastWritten = this.lastSeenWrittenAtMs.get(deviceId);
    if (lastWritten !== undefined && now - lastWritten < LAST_SEEN_THROTTLE_MS) {
      return;
    }
    this.lastSeenWrittenAtMs.set(deviceId, now);
    touchPairedDeviceLastSeen(this.deps.db, deviceId, now);
  }

  /** Brings everything that depends on pairing and owners up to date after either changes. */
  private refreshState(): void {
    updateSetupCodeFile(this.deps, this.currentIdentity);
    this.refreshAdvertisement();
    this.syncRemoteAccess();
  }

  private refreshAdvertisement(): void {
    if (!this.deps.advertiser || this.closed) {
      return;
    }
    const { nowMs, pairingState } = this.deps;
    this.deps.advertiser.update(
      buildHostServiceRecord(this.currentIdentity, this.address.port, pairingState, nowMs()),
    );
  }

  private syncRemoteAccess(): void {
    if (!this.deps.portMapper || this.closed) {
      return;
    }
    const hasOwner = countActiveOwners(this.deps.db) > 0;
    this.remoteAccessSyncPromise = this.deps.portMapper.syncOwnerState(hasOwner).catch((error) => {
      log('remote access sync error: %s', errorMessage(error));
    });
  }
}

export const startPrismHost = (options: PrismHostOptions): Promise<PrismHost> =>
  PrismHost.start(options);
