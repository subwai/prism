import { resetHostOwnership } from '#auth/devices';
import { type LoadedHostIdentity, loadOrCreateHostIdentity } from '#auth/identity';
import { LastSeenTimes } from '#auth/last-seen';
import { removeSetupCodeFile, updateSetupCodeFile } from '#auth/setup-code-file';
import type { HostLogBuffer } from '#control/log-buffer';
import type { ControlResetOwnershipResponse, ControlSettingsUpdateResponse } from '#control/types';
import { closeHostDatabase } from '#database/open';
import type { RemoteReachability } from '#discovery/remote/port-mapper';
import type { HostLibraryRuntime } from '#library/host-library';
import { countActiveOwners } from '#repositories/paired-devices';
import { startHostControlServer } from '#server/host-control-bridge';
import { applyLiveHostSettings } from '#server/host-live-settings';
import {
  buildHostServiceRecord,
  formatHostServerOrigin,
  type PrismHostOptions,
} from '#server/host-server-helpers';
import { openHostStartupDependencies, type StartupHostAdapter } from '#server/host-startup';
import {
  needsNewLibraryRuntime,
  type PrismHostDependencies,
  stopServerResources,
  switchHostLibraryRuntime,
} from '#server/library-lifecycle';
import type { HostSettings, PersistedHostSettings } from '#settings';
import { debug, errorMessage, OneAfterAnother } from '@prism/shared';

export type { PrismHostOptions } from '#server/host-server-helpers';

const log = debug('host:server');

/**
 * Running standalone Prism Host server. Owns `host.db`, the HTTP/2 mTLS server, pairing state,
 * optional mDNS and router port mapping, optional loopback control API, live events, and the
 * library runtime.
 */
export class PrismHost {
  readonly address: { host: string; port: number };
  readonly controlDir: string;
  readonly dataDir: string;
  readonly initialSetupCode: string | null;
  readonly origin: string;

  private readonly deps: PrismHostDependencies;
  private readonly lastSeenTimes: LastSeenTimes;
  private readonly librarySwitchQueue = new OneAfterAnother();
  private readonly settingsQueue = new OneAfterAnother();
  private closed = false;
  private currentIdentity: LoadedHostIdentity;
  private libraryRuntime: HostLibraryRuntime | null;
  private remoteAccessSyncPromise: Promise<void> = Promise.resolve();

  private constructor(deps: PrismHostDependencies) {
    this.deps = deps;
    this.lastSeenTimes = new LastSeenTimes(deps);
    this.dataDir = deps.options.dataDir;
    this.controlDir = deps.options.controlDir ?? deps.options.dataDir;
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
  get logBuffer(): HostLogBuffer {
    return this.deps.logBuffer;
  }
  get controlServer(): { host: string; port: number; token: string } | null {
    const server = this.deps.controlServer;
    return server ? { host: server.host, port: server.port, token: server.token } : null;
  }
  get settings(): HostSettings {
    return { ...this.deps.settings };
  }
  get isKeepingAwake(): boolean {
    return this.deps.keepAwake.isKeepingAwake;
  }
  get restartRequired(): boolean {
    return this.deps.settings.port !== this.address.port;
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
    let hostInstance: PrismHost | null = null;
    const { deps, onRemoteAccessChange } = await openHostStartupDependencies(
      options,
      () => hostInstance?.startupAdapter() ?? null,
    );

    const host = new PrismHost(deps);
    hostInstance = host;
    try {
      await host.finishStartup(onRemoteAccessChange);
      return host;
    } catch (error) {
      await host.close().catch(() => null);
      throw error;
    }
  }

  /** Local-only ownership reset: revokes all owners and opens a fresh one-time setup window. */
  resetOwnership(ttlMs?: number): ControlResetOwnershipResponse {
    const { revokedOwnerCount, window } = resetHostOwnership(this.deps.db, this.deps.pairingState, {
      nowMs: this.deps.nowMs(),
      ttlMs,
    });
    this.deps.logBuffer.info(
      'auth',
      `Ownership reset: revoked ${revokedOwnerCount} owner(s) and opened new setup window.`,
    );
    this.refreshState();
    return { code: window.formattedCode, expiresAtMs: window.expiresAtMs, revokedOwnerCount };
  }

  /** Gracefully stops control server, live events, port mapping, mDNS, HTTP/2, library, and `host.db`. */
  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.deps.logBuffer.info('server', `Stopping Prism Host "${this.currentIdentity.name}".`);
    removeSetupCodeFile(this.dataDir);
    await stopServerResources({ ...this.deps, libraryRuntime: null });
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
  private async finishStartup(
    onRemoteAccessChange: (reachability: RemoteReachability, publicAddress: string | null) => void,
  ): Promise<void> {
    // A mirror may have taken over while the rest of the host was still starting.
    this.openLibraryForNewRole();
    if (this.deps.options.controlServer === true) {
      const started = await startHostControlServer(this.deps, {
        configureLibraryRuntime: (updated) => this.configureLibraryRuntime(updated),
        getIdentity: () => this.currentIdentity,
        getLibrary: () => this.libraryRuntime,
        refreshAfterStateChange: () => this.refreshState(),
        requestShutdown: () => this.handleControlShutdown(),
        resetOwnership: (ttlMs) => this.resetOwnership(ttlMs),
        setIdentity: this.setIdentity,
        updateSettings: (patch) => this.updateSettings(patch, onRemoteAccessChange),
      });
      this.deps.controlEvents = started.controlEvents;
      this.deps.controlServer = started.controlServer;
    }
    if (this.deps.advertiser) {
      await this.deps.advertiser.start();
      this.refreshAdvertisement();
      this.deps.logBuffer.info('discovery', 'Started local-network mDNS announcing.');
    }
    if (this.deps.portMapper) {
      this.syncRemoteAccess();
      await this.waitForRemoteAccessSync();
    }
    updateSetupCodeFile(this.deps, this.currentIdentity);
    this.deps.logBuffer.info(
      'server',
      `Prism Host "${this.currentIdentity.name}" listening at ${this.origin}.`,
    );
    log('started %s at %s', this.currentIdentity.name, this.origin);
  }

  private readonly setIdentity = (reloaded: LoadedHostIdentity): void => {
    this.currentIdentity = reloaded;
  };

  private handleControlShutdown(): void {
    this.deps.logBuffer.info('server', 'Graceful shutdown requested via local control API.');
    const action = this.deps.options.onShutdownRequest
      ? Promise.resolve(this.deps.options.onShutdownRequest())
      : this.close();
    action.catch((error: unknown) => {
      log('control shutdown failed: %s', errorMessage(error));
    });
  }

  private updateSettings(
    patch: PersistedHostSettings,
    onRemoteAccessChange: (reachability: RemoteReachability, publicAddress: string | null) => void,
  ): Promise<ControlSettingsUpdateResponse> {
    return this.settingsQueue.run(() =>
      applyLiveHostSettings(
        this.deps,
        {
          getIdentity: () => this.currentIdentity,
          getLibrary: () => this.libraryRuntime,
          isClosed: () => this.closed,
          onRemoteAccessChange,
          refreshAfterStateChange: () => this.refreshState(),
          setIdentity: this.setIdentity,
          waitForRemoteAccessSync: () => this.waitForRemoteAccessSync(),
        },
        patch,
      ),
    );
  }

  // oxlint-disable-next-line no-unused-private-class-members -- Called on the new instance from static start().
  private startupAdapter(): StartupHostAdapter {
    return {
      configureLibraryRuntime: (updated) => this.configureLibraryRuntime(updated),
      emitLibraryActivity: () => this.libraryRuntime?.emitActivity(),
      getPortMapper: () => this.deps.portMapper,
      identity: this.currentIdentity,
      library: this.libraryRuntime,
      notifyControlStatus: (options) => this.deps.controlEvents?.notifyStatusChanged(options),
      openLibraryForNewRole: this.openLibraryForNewRole,
      publicAddress: this.publicAddress,
      recordDeviceSeen: (deviceId) => this.lastSeenTimes.record(deviceId),
      refreshAfterStateChange: () => this.refreshState(),
      setIdentity: this.setIdentity,
    };
  }

  /** Opens the library again if `host.db` has a new role for the host: a mirror that took over. */
  private readonly openLibraryForNewRole = (): void => {
    const identity = loadOrCreateHostIdentity(this.deps.db);
    if (identity.role === this.currentIdentity.role) {
      return;
    }
    this.setIdentity(identity);
    this.configureLibraryRuntime(identity)
      .then(() => !this.closed && this.refreshState())
      .catch((error: unknown) => log('opening the library failed: %s', errorMessage(error)));
  };

  private configureLibraryRuntime(updated: LoadedHostIdentity): Promise<void> {
    return this.librarySwitchQueue.run(async () => {
      if (this.closed || !needsNewLibraryRuntime(this.libraryRuntime, updated)) {
        return;
      }
      const previous = this.libraryRuntime;
      this.libraryRuntime = null;
      this.libraryRuntime = await switchHostLibraryRuntime({
        ...this.deps,
        isClosed: () => this.closed,
        onBecamePrimary: this.openLibraryForNewRole,
        previous,
        updated,
      });
      this.libraryRuntime?.thumbnails.setMakeAll(this.deps.settings.makeAllThumbnails);
      this.libraryRuntime?.emitActivity();
    });
  }

  private refreshState(): void {
    updateSetupCodeFile(this.deps, this.currentIdentity);
    this.refreshAdvertisement();
    this.syncRemoteAccess();
    this.deps.controlEvents?.notifyStatusChanged({ immediate: true });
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
