import type { LoadedHostIdentity } from '#auth/identity';
import type { HostDatabase } from '#database/open';
import type { MirrorProblem } from '#mirror/mirror-problem';
import { MirrorPuller } from '#mirror/mirror-puller';
import { findMirrorSource } from '#repositories/mirror-source';
import { listPairedDevices } from '#repositories/paired-devices';
import { MINIMUM_FREE_BYTES } from '@prism/library';
import { Http2SyncClient } from '@prism/sync';

/** How long a mirror keeps the files it replaced or deleted. */
const KEPT_DAYS = 30;

/** What a mirror works with, from the host's library runtime. */
export interface HostMirrorSources {
  /** How often to look for changes on the primary. */
  checkIntervalMs?: number;
  db: HostDatabase;
  /** The mirror's copy of the library. */
  folder: string;
  /** This host, which connects to the primary with its own keys. */
  host: LoadedHostIdentity;
  libraryId: string;
  nowMs: () => number;
  /** Hears that this host took over as the primary, so its library has to be opened again. */
  onBecamePrimary: () => void;
  /** Hears when a check finds another problem than the one before, or `null` once it is gone. */
  onProblemChanged: (problem: MirrorProblem | null) => void;
}

/** Starts following the primary this host was made a mirror of. */
export function openHostMirror(sources: HostMirrorSources): MirrorPuller {
  const { db, folder, host, libraryId, nowMs, onBecamePrimary, onProblemChanged } = sources;
  return new MirrorPuller({
    checkIntervalMs: sources.checkIntervalMs,
    connectPrimary: () => {
      const primary = findMirrorSource(db);
      if (!primary) {
        throw new Error('This mirror doesn’t know its primary.');
      }
      return Http2SyncClient.connect({
        clientIdentity: host,
        mode: { expectedHostFingerprint: primary.hostKey, kind: 'pinned' },
        origin: primary.origin,
      });
    },
    hostKey: host.spkiFingerprint,
    // The library's owners are paired with every host, so those paired here are the ones to trust.
    listOwners: () =>
      listPairedDevices(db).filter(({ revokedAtMs, role }) => role === 'owner' && !revokedAtMs),
    mirror: {
      db,
      folder,
      identity: { libraryId, mirrorHostId: host.hostId },
      keptDays: KEPT_DAYS,
      minimumFreeBytes: MINIMUM_FREE_BYTES,
      nowMs,
    },
    onBecamePrimary,
    onProblemChanged,
  });
}
