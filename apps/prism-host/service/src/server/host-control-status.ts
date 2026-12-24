import { listHostPairedDevices } from '#auth/devices';
import type { LoadedHostIdentity } from '#auth/identity';
import { isPairingWindowOpen, type PairingState } from '#auth/pairing-window';
import type { ControlPairingWindow, HostControlStatus } from '#control/types';
import { collectLocalNetworkAddresses } from '#discovery/local-network';
import { isLibraryFolderOnline, readHostDiskSpace } from '#disk/path-safety';
import type { HostLibraryRuntime } from '#library/host-library';
import type { PrismHostDependencies } from '#server/library-lifecycle';
import { idleHostActivity } from '#server/routes/status';
import { HOST_PRISM_VERSION } from '#version';
import type { DiskSpace } from '@prism/sync';

/** Where the status comes from while the host runs, as an owner can change both. */
interface LiveHost {
  getIdentity: () => LoadedHostIdentity;
  getLibrary: () => HostLibraryRuntime | null;
}

/**
 * The host's status, as its own window and command line show it. It is read many times a minute as
 * things change, so what only the disk can tell is kept from the last look at it.
 */
export class HostControlStatusReader {
  readonly #deps: PrismHostDependencies;
  readonly #host: LiveHost;
  #diskSpace: DiskSpace | null = null;
  #libraryOnline = false;

  constructor(deps: PrismHostDependencies, host: LiveHost) {
    this.#deps = deps;
    this.#host = host;
  }

  /** The status now, after looking at the disk. */
  async readFresh(): Promise<HostControlStatus> {
    const { libraryRootPath } = this.#host.getIdentity();
    const library = this.#host.getLibrary();
    const [libraryOnline, diskSpace] = await Promise.all([
      library ? library.checkOnline() : isLibraryFolderOnline(libraryRootPath),
      readHostDiskSpace(libraryRootPath ?? this.#deps.options.dataDir),
    ]);
    this.#libraryOnline = libraryOnline;
    this.#diskSpace = diskSpace;
    return { ...this.read(), libraryOnline };
  }

  /** The status now, without looking at the disk. */
  read(): HostControlStatus {
    const deps = this.#deps;
    const identity = this.#host.getIdentity();
    const library = this.#host.getLibrary();
    const nowMs = deps.nowMs();
    const network = collectLocalNetworkAddresses();
    return {
      activity: library
        ? library.currentActivity()
        : idleHostActivity(deps.events.connectedClients, nowMs),
      address: deps.server.address,
      devices: listHostPairedDevices(deps.db),
      diskSpace: this.#diskSpace,
      fingerprint: identity.spkiFingerprint,
      hostId: identity.hostId,
      isKeepingAwake: deps.keepAwake.isKeepingAwake,
      lanAddresses: network.ipv4Addresses,
      lanMacAddress: network.lanMacAddress,
      libraryId: identity.libraryId,
      libraryOnline: library?.isOnline ?? this.#libraryOnline,
      libraryRootPath: identity.libraryRootPath,
      name: identity.name,
      pairingWindow: readOpenPairingWindow(deps.pairingState, nowMs),
      pid: process.pid,
      prismVersion: deps.options.prismVersion ?? HOST_PRISM_VERSION,
      publicAddress: deps.portMapper?.publicAddress ?? null,
      remoteReachability: deps.portMapper?.reachability ?? { kind: 'disabled' },
      restartRequired: deps.settings.port !== deps.server.address.port,
      role: identity.role,
      settings: { ...deps.settings },
      startedAtMs: deps.startedAtMs,
      storedThumbnails: library?.thumbnails.stored() ?? null,
    };
  }
}

function readOpenPairingWindow(
  pairingState: PairingState,
  nowMs: number,
): ControlPairingWindow | null {
  const window = pairingState.activeWindow;
  if (!window || !isPairingWindowOpen(pairingState, nowMs)) {
    return null;
  }
  return {
    code: window.formattedCode,
    expiresAtMs: window.expiresAtMs,
    maxAttempts: window.maxAttempts,
    role: window.role,
  };
}
