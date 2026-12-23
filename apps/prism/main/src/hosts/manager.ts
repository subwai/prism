import { HostConnectionPool } from '#hosts/connection-pool';
import {
  browseHostFolders,
  closeHostPairingWindow,
  fetchHostStatus,
  listHostDevices,
  openHostPairingWindow,
  renameHostDevice,
  revokeHostDevice,
  setHostLibraryRoot,
  updateHostDeviceRole,
} from '#hosts/host-api';
import { makeHostPrimary } from '#hosts/make-primary';
import { MdnsHostBrowser } from '#hosts/mdns-browser';
import { decideHostEdit, fetchEditsForOwner } from '#hosts/owner-edits';
import { pairAndSaveHost } from '#hosts/pairing';
import { describeStatusFailure } from '#hosts/status-failure';
import { HostStore } from '#hosts/store';
import { HostWakeSender, type HostWakeSenderOptions } from '#hosts/wake-on-lan';
import {
  type DecideEditInput,
  type DiscoveredHost,
  type EditsForOwner,
  type HostFolderBrowseResult,
  type HostRole,
  type HostStatusResult,
  Listeners,
  type LocalDeviceInfo,
  type OpenPairingWindowInput,
  type PairedDeviceInfo,
  type PairHostInput,
  type PairHostResult,
  type PairingWindowInfo,
  type RenamePairedDeviceInput,
  type RevokePairedDeviceInput,
  type SavedHost,
  type SetHostLibraryRootInput,
  type SetHostLibraryRootResult,
  type UpdateHostAddressesInput,
  type UpdatePairedDeviceRoleInput,
  type WakeHostResult,
} from '@prism/shared';
import type { StreamRequestOptions, SyncStreamResponse } from '@prism/sync';

/** Options for creating a `HostManager`. */
export interface HostManagerOptions {
  connectTimeoutMs?: number;
  /** Directory where `device-identity.json` and `saved-hosts.json` are stored. */
  dataDirectory: string;
  /** Whether this is a development build, whose device name says "(dev)". */
  isDevelopmentBuild?: boolean;
  /** Optional custom mDNS browser (for tests). */
  mdnsBrowser?: MdnsHostBrowser;
  /** Desktop app version advertised during version negotiation. */
  prismVersion: string;
  requestTimeoutMs?: number;
  /** Optional Wake-on-LAN sender settings (for tests). */
  wake?: HostWakeSenderOptions;
}

/**
 * Coordinates Prism Host discovery, PAKE pairing, pinned-mTLS HTTP/2 connections, host management
 * RPCs, and main-process media streaming for remote libraries.
 */
export class HostManager {
  readonly store: HostStore;
  readonly pool: HostConnectionPool;
  readonly browser: MdnsHostBrowser;
  private readonly prismVersion: string;
  private readonly requestTimeoutMs: number | undefined;
  private readonly wakeSender: HostWakeSender;
  private readonly discoveredListeners = new Listeners<DiscoveredHost[]>();
  private readonly unsubscribeStore: () => void;
  private readonly unsubscribeBrowser: () => void;
  private knownSavedHostIds = new Set<string>();

  constructor(options: HostManagerOptions) {
    this.store = new HostStore(options.dataDirectory, options);
    this.browser = options.mdnsBrowser ?? new MdnsHostBrowser();
    this.pool = new HostConnectionPool(this.store, {
      connectTimeoutMs: options.connectTimeoutMs,
      resolveLiveAddress: (hostId) => {
        const live = this.browser.list().find((host) => host.hostId === hostId);
        return live ? { address: live.address, port: live.port } : null;
      },
    });
    this.prismVersion = options.prismVersion;
    this.requestTimeoutMs = options.requestTimeoutMs;
    this.wakeSender = new HostWakeSender(options.wake);

    this.unsubscribeStore = this.store.onSavedHostsChange((hosts) => {
      this.knownSavedHostIds = new Set(hosts.map((host) => host.hostId));
      this.emitDiscovered(this.browser.list());
    });

    this.unsubscribeBrowser = this.browser.onChange((discovered) => {
      this.syncDiscoveredLocalAddresses(discovered).catch(() => null);
      this.emitDiscovered(discovered);
    });
  }

  private apiDeps() {
    return {
      pool: this.pool,
      store: this.store,
      timeoutMs: this.requestTimeoutMs,
    };
  }

  private annotateDiscovered(hosts: readonly DiscoveredHost[]): DiscoveredHost[] {
    const annotated: DiscoveredHost[] = [];
    for (const host of hosts) {
      annotated.push({ ...host, paired: this.knownSavedHostIds.has(host.hostId) });
    }
    return annotated;
  }

  private emitDiscovered(rawHosts: readonly DiscoveredHost[]): void {
    this.discoveredListeners.tell(this.annotateDiscovered(rawHosts));
  }

  private async syncDiscoveredLocalAddresses(discovered: readonly DiscoveredHost[]): Promise<void> {
    if (discovered.length === 0) {
      return;
    }
    const saved = await this.store.listSavedHosts();
    this.knownSavedHostIds = new Set(saved.map((host) => host.hostId));
    const savedById = new Map(saved.map((host) => [host.hostId, host]));
    for (const host of discovered) {
      const existing = savedById.get(host.hostId);
      if (existing && (existing.addresses.local !== host.address || existing.port !== host.port)) {
        await this.store.updateHostAddresses(host.hostId, {
          local: host.address,
          port: host.port,
        });
      }
    }
  }

  onSavedHostsChange(listener: (hosts: SavedHost[]) => void): () => void {
    return this.store.onSavedHostsChange(listener);
  }
  onDiscoveredHostsChange(listener: (hosts: DiscoveredHost[]) => void): () => void {
    return this.discoveredListeners.add(listener);
  }
  localDevice(): Promise<LocalDeviceInfo> {
    return this.store.getLocalDeviceInfo();
  }
  async savedHosts(): Promise<SavedHost[]> {
    const hosts = await this.store.listSavedHosts();
    this.knownSavedHostIds = new Set(hosts.map((host) => host.hostId));
    return hosts;
  }
  async discoveredHosts(): Promise<DiscoveredHost[]> {
    const saved = await this.store.listSavedHosts();
    this.knownSavedHostIds = new Set(saved.map((host) => host.hostId));
    return this.annotateDiscovered(this.browser.list());
  }
  startDiscovery(): void {
    this.browser.start();
  }
  stopDiscovery(): void {
    this.browser.stop();
  }

  /** Pairs this computer with a Prism Host using a one-time PAKE code. */
  async pair(input: PairHostInput): Promise<PairHostResult> {
    const result = await pairAndSaveHost(input, {
      prismVersion: this.prismVersion,
      store: this.store,
      timeoutMs: this.requestTimeoutMs,
    });
    if (result.kind === 'paired') {
      // Close any old pooled connection if the user re-paired an existing host.
      await this.pool.closeHost(result.host.hostId);
    }
    return result;
  }

  /** Removes a saved host and closes any active HTTP/2 connection to it. */
  async removeSavedHost(hostId: string): Promise<void> {
    await this.pool.closeHost(hostId);
    await this.store.removeSavedHost(hostId);
  }

  /** Updates a saved host's optional custom hostname or port and resets its pooled connection. */
  async updateAddresses(input: UpdateHostAddressesInput): Promise<SavedHost> {
    const updated = await this.store.updateHostAddresses(input.hostId, {
      custom: input.customAddress,
      port: input.port,
    });
    await this.pool.closeHost(input.hostId);
    return updated;
  }

  async getStatus(hostId: string): Promise<HostStatusResult> {
    try {
      return { kind: 'online', status: await fetchHostStatus(this.apiDeps(), hostId) };
    } catch (error) {
      const failure = describeStatusFailure(error);
      if (failure.kind === 'unreachable') {
        this.wakeSender.maybeWakeOfflineLanHostById((id) => this.store.getSavedHost(id), hostId);
      }
      return failure;
    }
  }

  /** Sends a Wake-on-LAN Magic Packet to wake a sleeping LAN host using its saved MAC address. */
  async wakeHost(hostId: string): Promise<WakeHostResult> {
    return this.wakeSender.wakeHost(await this.store.getSavedHost(hostId));
  }

  listDevices(hostId: string): Promise<PairedDeviceInfo[]> {
    return listHostDevices(this.apiDeps(), hostId);
  }
  openPairingWindow(input: OpenPairingWindowInput): Promise<PairingWindowInfo> {
    return openHostPairingWindow(this.apiDeps(), input);
  }
  closePairingWindow(hostId: string): Promise<void> {
    return closeHostPairingWindow(this.apiDeps(), hostId);
  }
  renameDevice(input: RenamePairedDeviceInput): Promise<PairedDeviceInfo> {
    return renameHostDevice(this.apiDeps(), input);
  }
  updateDeviceRole(input: UpdatePairedDeviceRoleInput): Promise<PairedDeviceInfo> {
    return updateHostDeviceRole(this.apiDeps(), input);
  }
  revokeDevice(input: RevokePairedDeviceInput): Promise<void> {
    return revokeHostDevice(this.apiDeps(), input);
  }
  browseFolders(hostId: string, folderPath: string | null): Promise<HostFolderBrowseResult> {
    return browseHostFolders(this.apiDeps(), hostId, folderPath);
  }
  setLibraryRoot(input: SetHostLibraryRootInput): Promise<SetHostLibraryRootResult> {
    return setHostLibraryRoot(this.apiDeps(), input);
  }

  /**
   * Returns the saved host metadata, client TLS identity file path, and desktop version needed to
   * launch a `host-worker` utility process for `hostId`. Ensures the identity file exists on disk.
   */
  async getLaunchInfo(
    hostId: string,
  ): Promise<{ host: SavedHost; identityFile: string; prismVersion: string }> {
    const host = await this.store.getSavedHost(hostId);
    if (!host) {
      throw new Error(`Unknown paired host: ${hostId}`);
    }
    const isSeenLive =
      this.pool.hasActiveConnection(hostId) ||
      this.browser.list().some((discovered) => discovered.hostId === hostId);
    if (!isSeenLive) {
      this.wakeSender.maybeWakeOfflineLanHost(host);
    }
    await this.store.getOrCreateIdentity();
    return {
      host,
      identityFile: this.store.identityFilePath,
      prismVersion: this.prismVersion,
    };
  }

  makePrimary(hostId: string): Promise<void> {
    return makeHostPrimary(this.apiDeps(), hostId);
  }
  editsForOwner(hostId: string): Promise<EditsForOwner> {
    return fetchEditsForOwner(this.apiDeps(), hostId);
  }
  decideEdit(input: DecideEditInput): Promise<void> {
    return decideHostEdit(this.apiDeps(), input);
  }

  /** Remembers the role `hostId` holds for its library, as a host worker saw it on connecting. */
  async rememberHostRole(hostId: string, hostRole: HostRole): Promise<void> {
    await this.store.updateHostMetadata(hostId, { hostRole });
  }

  /**
   * Opens a multiplexed HTTP/2 binary stream on main's reusable pinned connection to `hostId`,
   * used by `media:` to stream remote originals and screen-sized previews directly to Chromium.
   */
  openMediaStream(hostId: string, options: StreamRequestOptions): Promise<SyncStreamResponse> {
    return this.pool.withClient(hostId, (client) => client.openStream(options), options.signal);
  }

  /** Waits for all queued store writes to finish before quitting. */
  flush(): Promise<unknown> {
    return this.store.flush();
  }

  /** Stops mDNS discovery, unsubscribes listeners, and closes all pooled HTTP/2 connections. */
  async close(): Promise<void> {
    this.unsubscribeStore();
    this.unsubscribeBrowser();
    this.browser.stop();
    await this.pool.closeAll();
  }
}
