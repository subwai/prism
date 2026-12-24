import type { PinnedOriginalsActivity } from '#pinned-originals';

/**
 * The kinds of disk work a library's worker schedules. Each kind has its own limit on how many
 * jobs run at once, because each strains something different: decoding uses the CPU, while
 * listing folders and reading files use the disk or the network share. A thumbnail job reads the
 * photo, then hands it to a `decode` job, so more photos can be read at once than decoded. A
 * `hash` job reads a file whole for a primary host's operation log.
 */
export const JOB_KINDS = [
  'thumbnail',
  'decode',
  'conversion',
  'folder',
  'tile',
  'details',
  'hash',
] as const;
export type JobKind = (typeof JOB_KINDS)[number];

export interface JobCounts {
  running: number;
  waiting: number;
}

/**
 * How far a walk through folders has got. A walk is either a view reading its folders, or the
 * library checking every folder.
 */
export interface WalkProgress {
  /** The folders looked at so far. */
  looked: number;
  /** The folders found so far, including those looked at. It grows as the walk finds more. */
  found: number;
  /** Whether the walk reads every folder in full, rather than only those that changed. */
  fullRead: boolean;
}

/**
 * How the library's last look at every folder ended: either the check at launch, or a full
 * read. Once no walk is running, it tells how up to date the catalog's folders are.
 */
export interface FolderCheck extends WalkProgress {
  /** When it ended. The window shows how long ago that was. */
  endedMs: number;
  /**
   * Whether it looked at every folder. One that stopped early, for example after an error, is
   * tried again: a full read resumes from where it stopped at the next launch, and a check
   * runs again when the share comes back.
   */
  complete: boolean;
}

/** How many of a library's photos have had their details read, out of how many it has. */
export interface DetailsProgress {
  /**
   * The photos whose details were read. Photos whose details could not be read count too, as
   * they are done.
   */
  read: number;
  photos: number;
  /** How many of `read` could not actually be read. */
  unreadable: number;
}

/** How far forgetting every photo's details has got, by entry number. */
export interface ForgetProgress {
  /** The last entry number done. */
  done: number;
  /** The largest entry number there is. */
  total: number;
}

/**
 * Why the next of this Mac's edits waits to be applied by a library's primary host. See each kind.
 */
export type OutboxWait =
  /** The host can't be reached now; edits wait here until it can. */
  | { kind: 'host-offline' }
  /** The host has the edits and is applying them, or will in a moment. */
  | { kind: 'applying' }
  /** A file this Mac added is still being uploaded. */
  | { kind: 'uploading' }
  /** An edit moves or renames `itemCount` items, more than about 500, so an owner must confirm it. */
  | { kind: 'waiting-for-owner'; itemCount: number }
  /** This Mac's clock was more than a day ahead when it made an edit; an owner can set it aside. */
  | { kind: 'clock-too-far-ahead' }
  /** The library's folder can't be reached on the host. */
  | { kind: 'library-offline' }
  /** The host refused an edit, or failed to apply one, for the reason `detail` gives. */
  | { kind: 'refused'; detail: string };

/**
 * What waits to go to the primary host from this Mac, for a library opened from a Prism Host.
 * Edits and added photos show at once from the outbox and wait there until the host has them.
 */
export interface OutboxActivity {
  /** Edits the host hasn't applied yet. */
  waitingEdits: number;
  /** Photos and videos added on this Mac that the host hasn't filed yet. */
  waitingAdds: number;
  /** Their size, in bytes. */
  waitingAddBytes: number;
  /** Edits the host set aside rather than applied, which the user hasn't dismissed yet. */
  setAsideEdits: number;
  /** Why the next edit waits; `null` while nothing waits. */
  wait: OutboxWait | null;
}

/** Why Prism takes no edits in a folder that is only a copy of a library. */
export const LIBRARY_COPY_REASON =
  'Prism Host keeps this folder as a copy, so it’s read-only. To make changes, open the library from its primary host.';

/**
 * What a library's worker and its catalog are busy with now, which the status bar shows. The
 * worker counts it from the work it already schedules, and sends it when it changes, at most a
 * few times a second. The window turns it into words.
 */
export interface Activity {
  jobs: Record<JobKind, JobCounts>;
  /** `null` while no walk is running. */
  walk: WalkProgress | null;
  /** `null` until a look at every folder has ended this session. */
  lastCheck: FolderCheck | null;
  /** Entries handed to the catalog that it has not written yet. */
  unsavedEntries: number;
  /** Whether the catalog is sorting a view again, because the catalog changed under it. */
  rebuildingViews: boolean;
  /** Whether the catalog is rebuilding the folder tree's listing, once writes stop. */
  rebuildingTree: boolean;
  /** How far reading photos' details has got across the library; `null` until it is counted. */
  details: DetailsProgress | null;
  /** How far forgetting every photo's details has got; `null` while none is under way. */
  forgettingDetails: ForgetProgress | null;
  /**
   * Whether Prism Host keeps the open folder only as a copy of a library, such as a mirror's or an
   * old primary's, so it is read-only. Never so for a library opened from a host, which says itself
   * whether it takes edits.
   */
  isLibraryCopy: boolean;
  /**
   * Whether the share the library is on is offline. While it is, the work above waits for it,
   * and the window shows what the catalog already has.
   */
  offline: boolean;
  /**
   * The name of the host that thumbnails and originals come from while the library's own can't be
   * reached, such as a mirror's; `null` while none stands in, and for a folder.
   */
  otherHost: string | null;
  /**
   * Whether photos' details read in the background and thumbnails ahead of the scroll wait for
   * a launch's check of every folder, which goes first.
   */
  waitingForLaunchCheck: boolean;
  /** What waits to go to the primary host, for a library opened from one; else `null`. */
  outbox: OutboxActivity | null;
  /** The originals this Mac keeps of a library opened from a host; else `null`. */
  pinned: PinnedOriginalsActivity | null;
}

/** An activity with nothing running, as for a worker that has not reported yet. */
export const IDLE_ACTIVITY: Activity = {
  details: null,
  forgettingDetails: null,
  isLibraryCopy: false,
  jobs: Object.fromEntries(JOB_KINDS.map((kind) => [kind, { running: 0, waiting: 0 }])) as Record<
    JobKind,
    JobCounts
  >,
  lastCheck: null,
  offline: false,
  otherHost: null,
  outbox: null,
  pinned: null,
  rebuildingTree: false,
  rebuildingViews: false,
  unsavedEntries: 0,
  waitingForLaunchCheck: false,
  walk: null,
};
