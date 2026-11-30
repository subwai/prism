import { type FolderStates, isDue, TO_CHECK, TO_READ } from '#photos/worker/indexer/folder-states';
import { type FullReadDue, fullReadDue } from '#photos/worker/indexer/full-read-due';
import type { FolderRead } from '#photos/worker/indexer/index-run';
import { WalkLane } from '#photos/worker/indexer/walk-lane';
import {
  lastCheckOf,
  markDueAsWalkBegins,
  type Pass,
  showProgress,
} from '#photos/worker/indexer/walker-pass';
import type { Walks } from '#photos/worker/indexer/walks';
import type { CurrentPriority, Scheduler } from '#photos/worker/scheduler/scheduler';
import type { Catalog } from '@prism/catalog';
import { type FolderCheck, Listeners, runAFewAtATime } from '@prism/shared';

// How many folders the walker hands the scheduler at once. The scheduler then reads them as its
// folder limits allow.
const READ_AHEAD = 16;

/** What the walker reads with, and whom it tells. */
export interface WalkerSources {
  catalog: Catalog;
  /** What the indexer knows of each folder. The walker looks at those that are due. */
  states: FolderStates;
  /** Holds back other work while the walker checks folders' times; see `PauseReason`. */
  scheduler: Scheduler;
  /** Where the walker shows how far it has got, for the status bar. */
  walks: Walks;
  now: () => number;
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

/** What the user or the share asked for while the walker was busy, for it to take up next. */
type Request = 'full read' | 'check again';

/**
 * Walks the library's folders, one folder at a time per slot, and keeps the catalog true to the
 * disk. There is one walker per library, so one count of its progress, which only goes up:
 * - each launch's check, and the weekly full read, taken up again after a quit if it did not end;
 * - Read Library Again, which turns the pass under way into a full read;
 * - the share's return, which has the pass under way look again at every folder.
 *
 * None of them runs a walk of its own. Each marks folders due in `FolderStates`, and the walker
 * takes the due folders in turn, shallowest first, in the background.
 */
export class LibraryWalker {
  #running: Promise<void> | null = null;
  #pass: Pass | null = null;
  #request: Request | null = null;
  #lastCheck: FolderCheck | null = null;
  readonly #listeners = new Listeners();
  /** Folders a read found inside a folder already resolved, which need no resolving. */
  readonly #foundByRead = new Set<string>();

  constructor(private readonly sources: WalkerSources) {}

  /**
   * Looks at every folder due, as each launch does: the folders whose times moved, or, about once
   * a week, every folder in full; see `fullReadDue`. Settles once the walker has nothing left to
   * look at. A call while it walks joins that walk.
   */
  checkEveryFolder(): Promise<void> {
    this.#running ??= this.#walk().finally(() => {
      this.#running = null;
    });
    return this.#running;
  }

  /**
   * Reads every folder in full, those read this session too, for what folder times miss. Settles
   * once the walker has nothing left to look at. The pass under way, unless it is a full read
   * begun this session, becomes this full read, so the share is walked once.
   */
  readEveryFolder(): Promise<void> {
    if (!this.#pass?.isFresh) {
      this.#request = 'full read';
    }
    return this.checkEveryFolder();
  }

  /**
   * Looks again at every folder, those read or checked this session too, as after the share was
   * offline, when the watcher saw nothing. A pass under way starts over; a full read stays one.
   */
  checkEveryFolderAgain(): Promise<void> {
    this.#request ??= 'check again';
    return this.checkEveryFolder();
  }

  /** How the last pass over every folder ended, or `null` before one has. */
  lastCheck(): FolderCheck | null {
    return this.#lastCheck;
  }

  /** Calls `listener` whenever `lastCheck` changes. */
  onChange(listener: () => void): () => void {
    return this.#listeners.add(listener);
  }

  /**
   * Walks until nothing is due: the library's own folder first and alone, as nothing inside a
   * folder that cannot be read can be read either, then the rest, a few at a time.
   */
  async #walk() {
    await this.#startPass();
    const own = await this.#lookAtOwnFolder();
    if (own?.error) {
      this.#endPass(false);
      return;
    }
    do {
      await runAFewAtATime({
        limit: READ_AHEAD,
        run: async ({ folderId, pass }) => {
          await this.#lookAt(folderId, pass, this.#background);
        },
        takeNext: () => this.#takeNext(),
      });
    } while (!this.sources.signal.aborted && (this.#request !== null || (await this.#listAgain())));
    this.#endPass(!this.sources.signal.aborted);
  }

  /** The priority of the walker's reads: background work, until the library closes. */
  readonly #background: CurrentPriority = () => (this.sources.signal.aborted ? null : 'background');

  /**
   * Starts the walk's first pass: lists the catalog's folders, and marks them due as the full read
   * due, or the request waiting, says.
   */
  async #startPass() {
    const { catalog, now, states } = this.sources;
    const fullReads = await catalog.call('fullReads');
    const listing = await catalog.call('lastReadsToWalk', '.');
    // Taken up only now, so a request made while the catalog answered is not lost or repeated.
    const request = this.#request;
    this.#request = null;
    const due: FullReadDue =
      request === 'full read' ? { kind: 'new' } : fullReadDue(fullReads, now());
    if (request === 'check again') {
      states.forget();
    }
    const start = markDueAsWalkBegins(states, listing, due, now());
    if (start.fullReadStartedMs !== null) {
      catalog.write({ at: start.fullReadStartedMs, kind: 'startFullRead' });
    }
    this.#beginPass(start.kind, start.isFresh);
  }

  /** Starts a full read of every folder afresh, noting in the catalog when it began. */
  #beginFullRead() {
    const { catalog, now, states } = this.sources;
    states.markToRead();
    catalog.write({ at: now(), kind: 'startFullRead' });
    this.#beginPass('full read', true);
  }

  /**
   * Starts a pass over the folders now due, in place of the one under way, if any. The status bar
   * then counts this one from the start.
   */
  #beginPass(kind: Pass['kind'], isFresh: boolean) {
    const { scheduler, states, walks } = this.sources;
    // A check is mostly one look at each folder's times, so it goes ahead of photos' details and
    // thumbnails ahead of the scroll; see `withLaunchCheckFirst`. A full read would hold them for
    // minutes, so it does not.
    scheduler.setPaused('launch check', kind === 'check');
    this.#pass?.progress.end();
    const lane = new WalkLane([...states.ids()].filter((id) => isDue(states.stateOf(id))));
    this.#pass = { isFresh, kind, lane, looked: 0, progress: walks.start(kind === 'full read') };
    this.#showProgress();
  }

  /** Looks at the library's own folder, if it is due, before anything inside it. */
  #lookAtOwnFolder(): Promise<FolderRead | null> {
    const pass = this.#pass as Pass;
    if (!isDue(this.sources.states.stateOf('.'))) {
      return Promise.resolve(null);
    }
    pass.lane.takeNext((id) => id === '.');
    return this.#lookAt('.', pass, () => (this.sources.signal.aborted ? null : 'visible'));
  }

  /** The next folder to look at, after taking up any request that came meanwhile. */
  #takeNext(): { folderId: string; pass: Pass } | null {
    if (this.sources.signal.aborted) {
      return null;
    }
    this.#takeUpRequest();
    const pass = this.#pass as Pass;
    const folderId = pass.lane.takeNext((id) => isDue(this.sources.states.stateOf(id)));
    this.#showProgress();
    return folderId === null ? null : { folderId, pass };
  }

  /** Turns the pass under way into what the user or the share asked for meanwhile. */
  #takeUpRequest() {
    const request = this.#request;
    this.#request = null;
    if (request === 'full read') {
      this.#beginFullRead();
    } else if (request === 'check again') {
      const { isFresh, kind } = this.#pass as Pass;
      this.sources.states.forget();
      this.#beginPass(kind, isFresh);
    }
  }

  /**
   * Looks at `folderId` for `pass` as its state says: a folder to check has its times looked at,
   * and is read if they moved; a folder to read is read. One no longer due is left alone.
   */
  async #lookAt(folderId: string, pass: Pass, priority: CurrentPriority) {
    try {
      const { now, states } = this.sources;
      const state = states.stateOf(folderId);
      if (state?.kind === 'to check' && (await this.sources.isUnchanged(folderId, priority))) {
        states.markChecked(folderId, now());
        return null;
      }
      if (!isDue(states.stateOf(folderId))) {
        return null;
      }
      return await this.#read(folderId, priority);
    } finally {
      pass.looked += 1;
      this.#showProgress();
    }
  }

  /** Reads `folderId` in full, and adds the folders it found that were not known to the walk. */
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
    this.#pass?.lane.add(found);
    return read;
  }

  /**
   * Lists the catalog's folders again once the lane runs dry, for those other reads wrote
   * meanwhile, such as the window's, and adds the ones not known yet. Returns whether there were
   * any.
   */
  async #listAgain(): Promise<boolean> {
    const { catalog, states } = this.sources;
    const pass = this.#pass as Pass;
    // Reads under way may still be writing the folders they found.
    await catalog.committed();
    const added = states.add(await catalog.call('lastReadsToWalk', '.'), () =>
      pass.kind === 'full read' ? TO_READ : TO_CHECK,
    );
    pass.lane.add(added);
    return added.length > 0;
  }

  /**
   * Ends the pass under way: notes how it ended for the status bar, and, for a full read that got
   * to the end, that it did in the catalog.
   */
  #endPass(complete: boolean) {
    const { catalog, now, scheduler } = this.sources;
    const pass = this.#pass as Pass;
    this.#lastCheck = lastCheckOf(pass, complete, now());
    if (complete && pass.kind === 'full read') {
      catalog.write({ at: now(), kind: 'finishFullRead' });
    }
    scheduler.setPaused('launch check', false);
    pass.progress.end();
    this.#pass = null;
    this.#foundByRead.clear();
    this.#listeners.tell();
  }

  #showProgress() {
    if (this.#pass) {
      showProgress(this.#pass);
    }
  }
}
