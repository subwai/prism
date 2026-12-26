import { HostConnectionPool } from '#hosts/connection/connection-pool';
import { HostWakeSender, type HostWakeSenderOptions } from '#hosts/connection/wake-on-lan';
import { saveDiscoveredAddresses } from '#hosts/discovery/discovered-addresses';
import { HostDiscovery } from '#hosts/discovery/host-discovery';
import {
  browseHostFolders,
  closeHostPairingWindow,
  fetchHostStatus,
  type HostApiDeps,
  listHostDevices,
  openHostPairingWindow,
  renameHostDevice,
  revokeHostDevice,
  setHostLibraryRoot,
  updateHostDeviceRole,
} from '#hosts/host-api';
import { pairAndSaveHost } from '#hosts/pairing';
import { makeHostPrimary } from '#hosts/roles/make-primary';
import { describeStatusFailure } from '#hosts/status-failure';
import { HostStore } from '#hosts/store';
import {
  type DiscoveredHost,
  type HostFolderBrowseResult,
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
import {
  type EditingRoles,
  type Http2SyncClient,
  MdnsHostBrowser,
  type StreamRequestOptions,
  type SyncStreamResponse,
} from '@prism/sync';

/** Options for creating a `HostManager`. */
export interface HostManagerOptions {
  /** Custom HTTP/2 connector (for unit tests); defaults to `Http2SyncClient.connect`. */
  connectClient?: typeof Http2SyncClient.connect;
  connectTimeoutMs?: number;
  /** Directory where `device-identity.json` and `saved-hosts.json` are stored. */
  dataDirectory: string;
  /** How long on-demand mDNS rediscovery waits after a connect failure (for tests). */
  discoverTimeoutMs?: number;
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

/** What a `host-worker` utility process needs to open a paired host's library. */
export interface HostLaunchInfo {
  host: SavedHost;
  /** The file with this computer's certificate and key. */
  identityFile: string;
  /** The other paired hosts that have the same library, such as its mirrors. */
  otherHosts: SavedHost[];
  prismVersion: string;
}

function findOtherHosts(host: SavedHost, savedHosts: readonly SavedHost[]): SavedHost[] {
  return savedHosts.filter(
    ({ hostId, libraryId }) =>
      libraryId !== null && libraryId === host.libraryId && hostId !== host.hostId,
  );
}

/**
 * Coordinates Prism Host discovery, PAKE pairing, pinned-mTLS HTTP/2 connections, host management
 * RPCs, and main-process media streaming for remote libraries.
 */
export class HostManager {
  readonly store: HostStore;
  readonly pool: HostConnectionPool;
  readonly browser: MdnsHostBrowser;
  readonly discovery: HostDiscovery;
  private readonly prismVersion: string;
  private readonly requestTimeoutMs: number | undefined;
  private readonly wakeSender: HostWakeSender;
  private readonly discoveredListeners = new Listeners<DiscoveredHost[]>();
  private readonly unsubscribeStore: () => void;
  private knownSavedHostIds = new Set<string>();

  constructor(options: HostManagerOptions) {
    this.store = new HostStore(options.dataDirectory, options);
    this.browser = options.mdnsBrowser ?? new MdnsHostBrowser();
    this.discovery = new HostDiscovery({
      browser: this.browser,
      discoverTimeoutMs: options.discoverTimeoutMs,
      onChange: (discovered) => this.emitDiscovered(discovered),
      persistAddresses: async (discovered) => {
        await saveDiscoveredAddresses(this.store, await this.savedHosts(), discovered);
      },
    });
    this.pool = new HostConnectionPool(this.store, {
      connectClient: options.connectClient,
      connectTimeoutMs: options.connectTimeoutMs,
      discoverLiveAddress: (hostId, lookup) => this.discovery.discoverEndpoint(hostId, lookup),
      resolveLiveAddress: (hostId) => this.discovery.resolveLiveAddress(hostId),
    });
    this.prismVersion = options.prismVersion;
    this.requestTimeoutMs = options.requestTimeoutMs;
    this.wakeSender = new HostWakeSender(options.wake);

    this.unsubscribeStore = this.store.onSavedHostsChange((hosts) => {
      this.knownSavedHostIds = new Set(hosts.map((host) => host.hostId));
      this.emitDiscovered(this.browser.list());
    });
  }

  /** What the calls to a paired host need, for those made without a method here. */
  apiDeps(): HostApiDeps {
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
    await this.savedHosts();
    return this.annotateDiscovered(this.browser.list());
  }
  startDiscovery(): void {
    this.discovery.startUi();
  }
  stopDiscovery(): void {
    this.discovery.stopUi();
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

  /** What it takes to launch `host-worker` for `hostId`. Makes this computer's identity if needed. */
  async getLaunchInfo(hostId: string): Promise<HostLaunchInfo> {
    await this.discovery.flushSaves();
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
      otherHosts: findOtherHosts(host, await this.store.listSavedHosts()),
      prismVersion: this.prismVersion,
    };
  }

  makePrimary(hostId: string): Promise<void> {
    return makeHostPrimary(this.apiDeps(), hostId);
  }

  /** Remembers the roles a host worker heard from `hostId`; an older host leaves out this Mac's. */
  async rememberRoles(hostId: string, { deviceRole, hostRole }: EditingRoles): Promise<void> {
    await this.store.updateHostMetadata(hostId, { hostRole, role: deviceRole });
  }

  /**
   * Opens a multiplexed HTTP/2 binary stream on main's reusable pinned connection to `hostId`,
   * used by `media:` to stream remote originals and screen-sized previews directly to Chromium.
   */
  openMediaStream(hostId: string, options: StreamRequestOptions): Promise<SyncStreamResponse> {
    return this.pool.withClient(hostId, (client) => client.openStream(options), options.signal);
  }

  /** Waits for all queued store writes to finish before quitting. */
  async flush(): Promise<unknown> {
    await this.discovery.flushSaves();
    return await this.store.flush();
  }

  /** Stops mDNS discovery, unsubscribes listeners, and closes all pooled HTTP/2 connections. */
  async close(): Promise<void> {
    this.unsubscribeStore();
    this.discovery.close();
    await this.pool.closeAll();
  }
}
