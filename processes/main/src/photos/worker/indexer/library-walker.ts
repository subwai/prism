import { type CheckTime, type FolderStates, isDue } from '#photos/worker/indexer/folder-states';
import type { FolderRead } from '#photos/worker/indexer/index-run';
import type { WalkLane } from '#photos/worker/indexer/walk-lane';
import type { CurrentPriority } from '#photos/worker/scheduler/scheduler';
import { Listeners, runAFewAtATime, type WalkProgress } from '@prism/shared';

// How many folders the walker hands the scheduler at once. The scheduler then reads them as its
// folder limits allow.
const READ_AHEAD = 16;

/** What the walker reads with. */
export interface WalkerSources {
  /** What the indexer knows of each folder. The walker looks at those that are due. */
  states: FolderStates;
  /** Stops the walker, as the library closes. */
  signal: AbortSignal;
  /** Whether `folderId` is on disk as the catalog has it, by one look at its folder times. */
  isUnchanged: (folderId: string, priority: CurrentPriority) => Promise<boolean>;
  /**
   * Reads `folderId` in full into the catalog. `resolving` finds it on disk with its links
   * resolved, for a folder the catalog knew, which may have changed.
   */
  read: (folderId: string, resolving: boolean, priority: CurrentPriority) => Promise<FolderRead>;
}

/** Who a lane of folders is for: a view's folders, or a pass over every folder. */
export interface LaneOwner {
  /** Whether a folder a read finds belongs in the lane, as one inside a view's folder does. */
  holds: (folderId: string) => boolean;
  /** Called as the walker has looked at each folder of the lane, with its read if it read it. */
  looked: (folderId: string, read: FolderRead | null) => void;
  /**
   * Called once nothing in the lane is due or under way. Returns folders to add to the lane, as a
   * pass that lists the catalog again does, or none, and the lane is then done.
   */
  drained: () => Promise<string[]>;
  /**
   * Called as the lane ends: `complete` once it is done, or not as its signal or the library's
   * aborts, or as another pass takes its place; with how many folders it looked at, of how many.
   */
  ended: (complete: boolean, progress: LaneProgress) => void;
  /** Whether it reads every folder in full, which the status bar says. */
  fullRead: boolean;
  /** When a folder the lane finds unchanged counts as checked; see `CheckTime`. */
  checkedAt: () => CheckTime;
}

/** How many folders a lane has looked at, of how many it holds. */
export interface LaneProgress {
  found: number;
  looked: number;
}

/** A lane the walker takes folders from, with how far it has got. */
interface OpenLane {
  folders: WalkLane;
  owner: LaneOwner;
  /** How many of its folders are being looked at now. */
  underWay: number;
  /** How many of its folders the walker has finished looking at. */
  looked: number;
  /** Its owner being asked for more folders, while it is. */
  draining: Promise<void> | null;
}

/**
 * Takes due folders in turn and looks at them, keeping the catalog true to the disk. There is
 * one walker per library, and nothing else walks its folders:
 * - the front lanes are the folders inside what the window shows, such as the filmstrip's, and
 *   folders the watcher saw change. They go first, newest first;
 * - the library lane is the pass over every folder under way, if any.
 *
 * Every lane is in the background, so the user's pause holds them; what the window shows itself
 * is read apart, at once. A folder is looked at once however many lanes hold it: one no longer
 * due is passed over without a call.
 */
export class LibraryWalker {
  #front: OpenLane[] = [];
  #library: OpenLane | null = null;
  #isWalking = false;
  /** Folders a read found inside a folder already resolved, which need no resolving. */
  readonly #foundByRead = new Set<string>();
  readonly #listeners = new Listeners();

  constructor(private readonly sources: WalkerSources) {}

  /** Adds a front lane, which goes before the others until it is done or `signal` aborts. */
  addFrontLane(folders: WalkLane, owner: LaneOwner, signal: AbortSignal): void {
    const lane = openLane(folders, owner);
    if (signal.aborted) {
      owner.ended(false, progressOf(lane));
      return;
    }
    this.#front.unshift(lane);
    this.#listeners.tell();
    signal.addEventListener('abort', () => this.#close(lane, false), { once: true });
    this.#run();
  }

  /** Sets the lane of the pass over every folder, in place of the one before, if any. */
  setLibraryLane(folders: WalkLane, owner: LaneOwner): void {
    if (this.#library) {
      this.#close(this.#library, false);
    }
    this.#library = openLane(folders, owner);
    this.#listeners.tell();
    this.#run();
  }

  /** Calls `listener` whenever `progress` may have changed. */
  onProgress(listener: () => void): () => void {
    return this.#listeners.add(listener);
  }

  /** How far the walker has got: the pass's lane while one runs, else the front lanes'. */
  progress(): WalkProgress | null {
    const lanes = this.#library ? [this.#library] : this.#front;
    if (lanes.length === 0) {
      return null;
    }
    const each = lanes.map((lane) => progressOf(lane));
    return {
      found: each.reduce((total, { found }) => total + found, 0),
      fullRead: lanes.some((lane) => lane.owner.fullRead),
      looked: each.reduce((total, { looked }) => total + looked, 0),
    };
  }

  /**
   * Looks at `folderId` as its state says: a folder to check has its times looked at, and is read
   * if they moved, or else counts as checked from `checkedAt`; a folder to read is read. One no
   * longer due is left alone. Returns the read, if it read the folder.
   */
  async lookAt(
    folderId: string,
    priority: CurrentPriority,
    checkedAt: CheckTime,
  ): Promise<FolderRead | null> {
    const { states } = this.sources;
    if (
      states.stateOf(folderId)?.kind === 'to check' &&
      (await this.sources.isUnchanged(folderId, priority))
    ) {
      states.markChecked(folderId, checkedAt);
      return null;
    }
    return isDue(states.stateOf(folderId)) ? this.#read(folderId, priority) : null;
  }

  /** Walks while any lane has folders due, a few at a time, unless it walks already. */
  #run() {
    if (this.#isWalking) {
      return;
    }
    this.#isWalking = true;
    this.#walk()
      .catch(() => null)
      .finally(() => {
        this.#isWalking = false;
        this.#foundByRead.clear();
        // A lane added as the walk ended is walked now.
        if (this.#lanes().length > 0 && !this.sources.signal.aborted) {
          this.#run();
        }
      });
  }

  async #walk() {
    while (this.#lanes().length > 0 && !this.sources.signal.aborted) {
      await runAFewAtATime({
        limit: READ_AHEAD,
        run: (next) => this.#lookInLane(next),
        takeNext: () => this.#takeNext(),
      });
      await Promise.all(this.#lanes().map((lane) => this.#drainIfDone(lane)));
    }
    for (const lane of this.#lanes()) {
      this.#close(lane, false);
    }
  }

  #lanes(): OpenLane[] {
    return this.#library ? [...this.#front, this.#library] : [...this.#front];
  }

  /** The next due folder, from the first lane that has one. */
  #takeNext(): { folderId: string; lane: OpenLane } | null {
    if (this.sources.signal.aborted) {
      return null;
    }
    const isWanted = (id: string) => isDue(this.sources.states.stateOf(id));
    for (const lane of this.#lanes()) {
      const folderId = lane.folders.takeNext(isWanted);
      if (folderId !== null) {
        lane.underWay += 1;
        this.#listeners.tell();
        return { folderId, lane };
      }
    }
    return null;
  }

  async #lookInLane({ folderId, lane }: { folderId: string; lane: OpenLane }) {
    let read: FolderRead | null = null;
    try {
      read = await this.lookAt(folderId, this.#background, lane.owner.checkedAt());
    } finally {
      lane.underWay -= 1;
      lane.looked += 1;
      lane.owner.looked(folderId, read);
      this.#listeners.tell();
      // A lane may be done before the others, as a view's folders are long before a pass ends.
      this.#drainIfDone(lane).catch(() => null);
    }
  }

  /** The priority of the walker's reads: background work, until the library closes. */
  readonly #background: CurrentPriority = () => (this.sources.signal.aborted ? null : 'background');

  /**
   * Asks the owner of `lane` for more folders once it has none due and none under way, and closes
   * the lane if it has none.
   */
  #drainIfDone(lane: OpenLane): Promise<void> {
    const isWanted = (id: string) => isDue(this.sources.states.stateOf(id));
    if (lane.draining || lane.underWay > 0 || !lane.folders.isDone(isWanted)) {
      return lane.draining ?? Promise.resolve();
    }
    lane.draining = (async () => {
      // A catalog that closes with the library answers no more, which ends the lane.
      const more = await lane.owner.drained().catch(() => null);
      lane.draining = null;
      if (more && more.length > 0) {
        lane.folders.add(more);
        this.#run();
      } else {
        this.#close(lane, more !== null && !this.sources.signal.aborted);
      }
    })();
    return lane.draining;
  }

  /** Takes `lane` out of the walk, and tells its owner how it ended. */
  #close(lane: OpenLane, complete: boolean) {
    if (!this.#lanes().includes(lane)) {
      return;
    }
    this.#front = this.#front.filter((each) => each !== lane);
    if (this.#library === lane) {
      this.#library = null;
    }
    lane.owner.ended(complete, progressOf(lane));
    this.#listeners.tell();
  }

  /** Reads `folderId` in full, and adds the folders it found that were not known to the lanes. */
  async #read(folderId: string, priority: CurrentPriority) {
    const { states } = this.sources;
    const resolving = !this.#foundByRead.has(folderId);
    let read = await this.sources.read(folderId, resolving, priority);
    // A read under way as the folder was marked again is shared, as the scheduler joins jobs on
    // one folder, but it may miss what changed, so the folder is still to read. It is read once
    // more, not again and again: the next pass gets to one that keeps changing.
    if (states.stateOf(folderId)?.kind === 'to read') {
      read = await this.sources.read(folderId, resolving, priority);
    }
    const found = read.subfolders.filter((id) => states.addFound(id));
    for (const id of found) {
      this.#foundByRead.add(id);
    }
    for (const lane of this.#lanes()) {
      lane.folders.add(found.filter((id) => lane.owner.holds(id)));
    }
    return read;
  }
}

function progressOf(lane: OpenLane): LaneProgress {
  return { found: lane.folders.size, looked: lane.looked + lane.folders.skipped };
}

function openLane(folders: WalkLane, owner: LaneOwner): OpenLane {
  return { draining: null, folders, looked: 0, owner, underWay: 0 };
}
