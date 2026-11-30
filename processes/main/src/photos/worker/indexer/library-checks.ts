import type { IndexOptions } from '#photos/worker/indexer/index-run';
import type { Indexer } from '#photos/worker/indexer/indexer';
import type { Scheduler } from '#photos/worker/scheduler/scheduler';
import type { Catalog, FullReads } from '@prism/catalog';
import { type FolderCheck, JoinableRun, Listeners } from '@prism/shared';

/**
 * How long each launch's check of a library reads only the folders that changed before it reads
 * every folder in full again, for what their times miss: folders whose times a tool set back,
 * and files rewritten in place. A full read that began longer ago than this is too old to take
 * up again.
 */
const FULL_READ_EVERY_MS = 7 * 24 * 60 * 60 * 1000;

/** Every folder of the library, from its own folder down. */
const EVERY_FOLDER = { directoryId: '.', recursive: true };

/**
 * Which full read a launch's check makes:
 * - `none`, because the last one got to the end within the last week;
 * - `resume` the one the library closed during, from when it started, unless that was over a
 *   week ago;
 * - otherwise a `new` one.
 */
export type FullReadDue =
  | { kind: 'none' }
  | { kind: 'resume'; startedMs: number }
  | { kind: 'new' };

/** Which full read a launch's check at `now` makes, from the library's `FullReads`. */
export function fullReadDue({ lastMs, startedMs }: FullReads, now: number): FullReadDue {
  if (lastMs !== null && now - lastMs <= FULL_READ_EVERY_MS) {
    return { kind: 'none' };
  }
  return startedMs !== null && now - startedMs <= FULL_READ_EVERY_MS
    ? { kind: 'resume', startedMs }
    : { kind: 'new' };
}

interface CheckSources {
  catalog: Catalog;
  indexer: Indexer;
  /** The time now, which tests set. */
  now: () => number;
  /** Lets a launch's check go ahead of other disk work. */
  scheduler: Scheduler;
  /** Stops every read, as the library closes. */
  signal: AbortSignal;
}

/** A pass over every folder under way: a launch's check, or a full read. */
interface Pass {
  /** Settles once its walk has stopped. */
  done: Promise<void>;
  /**
   * Whether it reads every folder in full from the start, as a full read begun this session
   * does. Any other pass makes way for a full read the user asks for.
   */
  readsEveryFolderAfresh: boolean;
  /** Stops its walk, as a full read takes over from it. */
  stopper: AbortController;
  /** The full read that took over from it, if one did. */
  takenOverBy?: Promise<void>;
}

/**
 * The library's passes over every folder: each launch's check, and full reads. Both read in the
 * background, share their reads with the views' reads, and stop when the library closes. Only one
 * runs at a time, so the status bar shows one count that only goes up. `lastCheck` says how the
 * last of either ended, and `onChange` listeners are called when that changes.
 */
export function libraryChecks({ catalog, indexer, now, scheduler, signal }: CheckSources) {
  let pass: Pass | undefined;
  /** The check of every folder. Another check asked for while one is under way joins it. */
  const everyFolderCheck = new JoinableRun(check);
  let lastCheck: FolderCheck | null = null;
  const listeners = new Listeners();

  /**
   * Looks at every folder as `options` say until done or `stopped`, records how it ended in
   * `lastCheck`, and settles with whether it looked at every one. A pass stopped for a full read
   * leaves `lastCheck` to that read.
   */
  async function lookAtEveryFolder(stopped: AbortSignal, options?: IndexOptions) {
    const run = indexer.index(EVERY_FOLDER, AbortSignal.any([signal, stopped]), options);
    await run.done;
    if (stopped.aborted) {
      return false;
    }
    const complete = !signal.aborted && run.error === null;
    lastCheck = { ...run.walk, complete, endedMs: now() };
    listeners.tell();
    return complete;
  }

  /**
   * Looks at every folder until done or `stopped`, reading only those that changed, ahead of
   * photos' details read in the background and thumbnails ahead of the scroll. Those start again
   * once it ends, stops or fails, as when a full read takes over from it. It is mostly one look at
   * each folder's times, so it does not last long. While the share is offline, it waits with all
   * other work, and goes on once the share is back.
   */
  async function lookAtChangedFolders(stopped: AbortSignal) {
    scheduler.setPaused('launch check', true);
    try {
      return await lookAtEveryFolder(stopped);
    } finally {
      scheduler.setPaused('launch check', false);
    }
  }

  /**
   * Reads every folder in full, including those read this session.
   * - A read taken up again from `resumedFrom` skips the folders the catalog says were read since
   *   then, wherever they were read.
   * - Its start is recorded before any folder is read. If the library closes during the read, the
   *   next launch takes it up again from there, however far it got.
   * - A read that gets to the end, its own folder included, is recorded as finished instead.
   */
  async function readInFull(stopped: AbortSignal, resumedFrom?: number) {
    indexer.forget();
    await catalog.committed(catalog.write({ at: resumedFrom ?? now(), kind: 'startFullRead' }));
    if (await lookAtEveryFolder(stopped, { fullRead: true, readSince: resumedFrom })) {
      await catalog.committed(catalog.write({ at: now(), kind: 'finishFullRead' }));
    }
  }

  /**
   * Starts `walk` once `before` settles, as the pass under way, and returns it. `walk` stops when
   * the signal it is given aborts.
   */
  function startPass(
    readsEveryFolderAfresh: boolean,
    walk: (stopped: AbortSignal) => Promise<unknown>,
    before?: Promise<void>,
  ): Pass {
    const stopper = new AbortController();
    const done = (async () => {
      await before;
      await walk(stopper.signal);
    })().finally(() => {
      if (pass?.done === done) {
        pass = undefined;
      }
    });
    pass = { done, readsEveryFolderAfresh, stopper };
    return pass;
  }

  /**
   * Reads every folder of the library again in full, including those read this session, for
   * what a folder's times miss; see `FolderTimes`.
   * - While a full read this session began is under way, it settles with that one instead of
   *   starting another.
   * - Any other pass under way, a launch's check or a full read taken up again from an earlier
   *   launch, reads only some folders again. It stops, and the new read starts once its walk has,
   *   so two passes never walk the share at once.
   */
  function readEveryFolder(): Promise<void> {
    if (pass?.readsEveryFolderAfresh) {
      return pass.done;
    }
    const stopping = pass;
    stopping?.stopper.abort();
    const fullRead = startPass(true, (stopped) => readInFull(stopped), stopping?.done);
    if (stopping) {
      stopping.takenOverBy = fullRead.done;
    }
    return fullRead.done;
  }

  /**
   * Looks at every folder the catalog knows, and those found inside them, so the catalog catches
   * up with what changed while the library was closed or its share offline, removed folders
   * included. Settles once every folder has been looked at.
   * - A folder is read only if it changed since the catalog last read it (see `FolderTimes`),
   *   ahead of photos' details read in the background and thumbnails ahead of the scroll.
   * - About once a week every folder is read, as `readEveryFolder` does, taking up the last full
   *   read if it did not get to the end.
   * - A check asked for while one is under way joins it.
   * - A full read asked for while it runs takes over, and it settles once that read does.
   */
  function checkEveryFolder(): Promise<unknown> {
    return everyFolderCheck.run();
  }

  async function check(): Promise<void> {
    const due = fullReadDue(await catalog.call('fullReads'), now());
    // A full read already asked for reads every folder anyway.
    if (pass) {
      return pass.done;
    }
    const own = startPassFor(due);
    await own.done;
    return own.takenOverBy;
  }

  /** Starts the pass a launch's check makes when `due` says which full read is due. */
  function startPassFor(due: FullReadDue): Pass {
    switch (due.kind) {
      case 'none': {
        return startPass(false, (stopped) => lookAtChangedFolders(stopped));
      }
      case 'resume': {
        return startPass(false, (stopped) => readInFull(stopped, due.startedMs));
      }
      default: {
        return startPass(true, (stopped) => readInFull(stopped));
      }
    }
  }

  return {
    checkEveryFolder,
    lastCheck: () => lastCheck,
    onChange(listener: () => void): () => void {
      return listeners.add(listener);
    },
    readEveryFolder,
  };
}

export type LibraryChecks = ReturnType<typeof libraryChecks>;
