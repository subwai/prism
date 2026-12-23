import type { HostDatabase } from '#database/open';
import type { MirrorIdentity } from '#mirror/mirror-folder';

/** This host's own copy of the primary's library. */
export interface Mirror {
  db: HostDatabase;
  /** The copy's folder, which `claimMirrorFolder` made this mirror's. */
  folder: string;
  identity: MirrorIdentity;
  /** How many days a file the mirror replaced or deleted is kept; 0 keeps none. */
  keptDays: number;
  /** What copying a file must leave free on the disk. */
  minimumFreeBytes: number;
  nowMs: () => number;
}
