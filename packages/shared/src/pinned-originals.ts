import { idsAbove, isInsideFolder, LIBRARY_FOLDER_ID } from '#entry-ids';

// A library opened from a Prism Host shows what its catalog knows, and streams each original from
// the host as it is opened. The user can pin folders, or the whole library, to keep their
// originals on this Mac as well: a read-only copy, which the host worker downloads in the
// background and which shows when no host can be reached.

/** Why downloading pinned originals waits. See each kind. */
export type PinnedWait =
  /** No host can be reached now; downloads go on once one can. */
  | { kind: 'host-offline' }
  /** Another download would leave less than `minimumFreeBytes` free on this Mac's disk. */
  | { kind: 'disk-nearly-full'; minimumFreeBytes: number };

/** How much the pinned folders hold, and how much of it this Mac holds, as last counted. */
export interface PinnedCounts {
  /** The files in the pinned folders. */
  wantedFiles: number;
  wantedBytes: number;
  /** Of those, the ones this Mac holds an up-to-date copy of. */
  heldFiles: number;
  heldBytes: number;
}

/** What the window shows of a host library's pinned originals. */
export interface PinnedOriginalsActivity {
  /** The folders the user pinned; `.` pins the whole library. */
  folders: string[];
  /** `null` until the pinned folders have been counted, after a pin changes or the app opens. */
  counts: PinnedCounts | null;
  /** What the worker is doing: going through the pinned folders to count, or downloading. */
  phase: 'idle' | 'counting' | 'downloading';
  /** Why downloads wait; `null` while nothing stops them. */
  wait: PinnedWait | null;
}

/** What the window can ask of a library on a host about its pinned originals. */
export interface PinnedOriginalsAPI {
  /**
   * Pins the folder `folderId`, or `.` for the whole library, or unpins it. Returns the pinned
   * folders now, so the window shows the change before the next activity report.
   */
  setFolderPinned: (folderId: string, isPinned: boolean) => Promise<string[]>;
}

/** The pinned folder that is `folderId` or holds it, if there is one. */
export function pinnedFolderHolding(pinned: readonly string[], folderId: string): string | null {
  const candidates = new Set([folderId, ...idsAbove(folderId)]);
  return pinned.find((folder) => candidates.has(folder)) ?? null;
}

/**
 * The pinned folders once `folderId` is pinned or unpinned. A folder inside a pinned one is
 * already kept, so pinning it changes nothing, and pinning a folder replaces the pins inside it.
 * Unpinning takes off only that folder's own pin.
 */
export function withFolderPinned(
  pinned: readonly string[],
  folderId: string,
  isPinned: boolean,
): string[] {
  if (!isPinned) {
    return pinned.filter((folder) => folder !== folderId);
  }
  if (pinnedFolderHolding(pinned, folderId) !== null) {
    return [...pinned];
  }
  const outside = pinned.filter(
    (folder) => folderId !== LIBRARY_FOLDER_ID && !isInsideFolder(folder, folderId),
  );
  return [...outside, folderId].toSorted();
}
