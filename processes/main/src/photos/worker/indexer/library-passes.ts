import { type FolderStates, isDue, TO_CHECK, TO_READ } from '#photos/worker/indexer/folder-states';
import { type FullReadDue, fullReadDue } from '#photos/worker/indexer/full-read-due';
import type { LaneOwner, LibraryWalker } from '#photos/worker/indexer/library-walker';
import { WalkLane } from '#photos/worker/indexer/walk-lane';
import { markDueAsWalkBegins, type Pass } from '#photos/worker/indexer/walker-pass';
import type { Scheduler } from '#photos/worker/scheduler/scheduler';
import type { Catalog } from '@prism/catalog';
import { type FolderCheck, Listeners } from '@prism/shared';

/** What the passes over every folder use. */
export interface PassSources {
  catalog: Catalog;
  /** What the indexer knows of each folder. A pass marks folders due in it. */
  states: FolderStates;
  /** Walks the folders due. */
  walker: LibraryWalker;
  /** Holds back other work while a check runs; see `PauseReason`. */
  scheduler: Scheduler;
  now: () => number;
  /** Stops every pass, as the library closes. */
  signal: AbortSignal;
}

/** What the user or the share asked for while a pass was starting, for it to take up. */
type Request = 'full read' | 'check again';

/**
 * The library's passes over every folder, one at a time, which the walker walks as its library
 * lane:
 * - each launch's check, and the weekly full read, taken up again after a quit if it did not end;
 * - Read Library Again, which turns the pass under way into a full read;
 * - the share's return, which has the pass under way look again at every folder.
 *
 * Each marks folders due and hands the walker a lane of them, so the share is walked once, and
 * the status bar shows one count, which only goes up.
 */
export class LibraryPasses {
  #pass: Pass | null = null;
  #running: Promise<void> | null = null;
  #idle: PromiseWithResolvers<void> | null = null;
  #request: Request | null = null;
  #lastCheck: FolderCheck | null = null;
  readonly #listeners = new Listeners();

  constructor(private readonly sources: PassSources) {}

  /**
   * Looks at every folder due, as each launch does: the folders whose times moved, or, about once
   * a week, every folder in full; see `fullReadDue`. Settles once no pass is under way. A call
   * while one is joins it.
   */
  checkEveryFolder(): Promise<void> {
    this.#running ??= this.#run().finally(() => {
      this.#running = null;
    });
    return this.#running;
  }

  /**
   * Reads every folder in full, those read this session too, for what folder times miss. The pass
   * under way, unless it is a full read begun this session, becomes this full read.
   */
  readEveryFolder(): Promise<void> {
    if (this.#pass && !this.#pass.isFresh) {
      this.#beginFullRead();
    } else if (!this.#pass) {
      this.#request = 'full read';
    }
    return this.checkEveryFolder();
  }

  /**
   * Looks again at every folder, those read or checked this session too, as after the share was
   * offline, when the watcher saw nothing. A pass under way starts over; a full read stays one.
   */
  checkEveryFolderAgain(): Promise<void> {
    if (this.#pass) {
      this.sources.states.forget();
      this.#beginPass(this.#pass.kind, this.#pass.isFresh);
    } else {
      this.#request ??= 'check again';
    }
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
   * Runs passes until none is under way: the library's own folder first and alone, as nothing
   * inside a folder that cannot be read can be read either, then the rest, in the walker.
   */
  async #run() {
    this.#idle = Promise.withResolvers();
    await this.#startPass();
    const pass = this.#pass as Pass;
    const own = isDue(this.sources.states.stateOf('.'))
      ? await this.sources.walker.lookAt(
          '.',
          () => (this.sources.signal.aborted ? null : 'visible'),
          pass.checkedAt,
        )
      : null;
    if (own?.error || this.sources.signal.aborted) {
      this.#endPass(pass, false, { found: this.sources.states.size, looked: 1 });
    } else {
      // A request taken up meanwhile may have begun another pass, which is walked instead.
      const current = this.#pass as Pass;
      current.isWalking = true;
      this.#walk(current);
    }
    await this.#idle.promise;
  }

  /**
   * Starts the first pass: lists the catalog's folders, and marks them due as the full read due,
   * or the request waiting, says.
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

  /** Starts a pass over the folders now due, in place of the one under way, if any. */
  #beginPass(kind: Pass['kind'], isFresh: boolean) {
    const { scheduler } = this.sources;
    // A check is mostly one look at each folder's times, so it goes ahead of photos' details and
    // thumbnails ahead of the scroll; see `withLaunchCheckFirst`. A full read would hold them for
    // minutes, so it does not.
    scheduler.setPaused('launch check', kind === 'check');
    const isWalking = this.#pass?.isWalking ?? false;
    // The pass under way, if any, ends here, and so dates the folders it checked.
    if (this.#pass) {
      this.#pass.checkedAt.ms ??= this.sources.now();
    }
    const pass: Pass = { checkedAt: { ms: null }, isFresh, isWalking, kind };
    this.#pass = pass;
    if (isWalking) {
      this.#walk(pass);
    }
  }

  /**
   * Hands the walker the folders due for `pass`, as the library lane. They are taken now, not as
   * the pass begins, as the read of the library's own folder may have found more.
   */
  #walk(pass: Pass) {
    const { states } = this.sources;
    const due = [...states.ids()].filter((id) => isDue(states.stateOf(id)));
    // The library's own folder, read first, is passed over, but counts as looked at.
    const lane = new WalkLane(new Set(['.', ...due]));
    const owner: LaneOwner = {
      checkedAt: () => pass.checkedAt,
      drained: () => this.#listAgain(pass),
      ended: (complete, progress) => {
        if (this.#pass === pass) {
          this.#endPass(pass, complete, progress);
        }
      },
      fullRead: pass.kind === 'full read',
      holds: () => true,
      looked: () => null,
    };
    this.sources.walker.setLibraryLane(lane, owner);
  }

  /**
   * Lists the catalog's folders again once the lane of `pass` runs dry, for those other reads
   * wrote meanwhile, such as the window's, and returns the ones not known yet.
   */
  async #listAgain(pass: Pass): Promise<string[]> {
    const { catalog, states } = this.sources;
    // Reads under way may still be writing the folders they found.
    await catalog.committed();
    return states.add(await catalog.call('lastReadsToWalk', '.'), () =>
      pass.kind === 'full read' ? TO_READ : TO_CHECK,
    );
  }

  /**
   * Ends `pass`: notes how it ended for the status bar, and, for a full read that got to the end,
   * that it did in the catalog.
   */
  #endPass(pass: Pass, complete: boolean, progress: { found: number; looked: number }) {
    const { catalog, now, scheduler } = this.sources;
    const fullRead = pass.kind === 'full read';
    const endedMs = now();
    // Every folder the pass found unchanged counts as checked from now, however long it took.
    pass.checkedAt.ms = endedMs;
    this.#lastCheck = { complete, endedMs, fullRead, ...progress };
    if (complete && fullRead) {
      catalog.write({ at: now(), kind: 'finishFullRead' });
    }
    scheduler.setPaused('launch check', false);
    this.#pass = null;
    this.#listeners.tell();
    this.#idle?.resolve();
  }
}
