import { type HostDatabase, runHostTransaction } from '#database/open';
import type { ApplyContext } from '#notes/applying/apply-context';
import { applyEdit } from '#notes/applying/apply-edit';
import { type EditOutcome, setAside, waitFor } from '#notes/applying/edit-outcome';
import { keepEditRecords } from '#notes/applying/edit-records';
import type { NotesLibrary } from '#notes/applying/notes-library';
import { findNextNote, finishNoteTurn, waitOfNextNote } from '#notes/device-sequence';
import { readStoredNote } from '#notes/read-stored-note';
import { insertNoteResult } from '#repositories/note-results';
import { listDevicesWithNotes, markApplyStarted, type StoredNote } from '#repositories/notes';
import { debug, errorMessage, JoinableRun } from '@prism/shared';
import type { Note, NoteWait, OperationChange } from '@prism/sync';

const log = debug('host:notes');

// Applies the notes devices sent, each device's in the order it made them, one note at a time.
// Each note's turn goes:
//
// 1. Take the device's next note in its unbroken run; see `device-sequence.ts`.
// 2. Hold it while the library's folder can't be reached.
// 3. Record that its write is starting, then apply it to the files and the catalog, by the merge
//    rules; see `applying/`. Every write into an original goes through the safe writer. A note
//    a crash cut off is applied again at the next start, knowing it was interrupted.
// 4. In one transaction, keep its result for its device, the clocks and file states the merge
//    rules need later, log what it changed for mirrors, and end its turn, which deletes the note.
//
// Devices take turns, a note each, so one device's long run doesn't hold up another's.

/** How often held notes are looked at again, such as one whose turn failed. */
const RECHECK_INTERVAL_MS = 10 * 60 * 1000;

/** The operation log, as the applier writes into it what notes changed in the library's files. */
export interface NoteLog {
  /**
   * Logs what was changed outside Prism in the same places first, so the log keeps the order things
   * happened in. Called just before the transaction that `add` runs in.
   */
  addEarlierOutsideChanges: (changes: readonly OperationChange[]) => void;
  /** Logs `changes`, in the transaction that records the note's result. */
  add: (changes: readonly OperationChange[]) => void;
}

/** What a `NoteApplier` works with. */
export interface NoteApplierOptions {
  db: HostDatabase;
  library: NotesLibrary;
  log: NoteLog;
}

/** How one note's turn went: it ended with a result, or the note is held, and why. */
type TurnEnd = { kind: 'ended' } | { kind: 'held'; wait: NoteWait };

/** Applies the notes devices sent; see the top of this file. */
export class NoteApplier {
  readonly #db: HostDatabase;
  readonly #library: NotesLibrary;
  readonly #log: NoteLog;
  readonly #run = new JoinableRun(() => this.#applyWhileWanted());
  /**
   * Why each device's next note was held, by device ID, as its last turn found. Kept in memory:
   * after a restart, the first look finds it anew.
   */
  readonly #waits = new Map<string, NoteWait>();
  readonly #recheckTimer: NodeJS.Timeout;
  /** Stop hearing of the changes that may let held notes be applied. */
  readonly #stopListening: (() => void)[];
  /** Whether something changed since the run under way began, so it runs once more. */
  #isWanted = false;
  #isPaused = false;
  #isClosed = false;

  constructor({ db, library, log: noteLog }: NoteApplierOptions) {
    this.#db = db;
    this.#log = noteLog;
    this.#library = library;
    this.#recheckTimer = setInterval(() => this.wake(), RECHECK_INTERVAL_MS);
    // A host that is stopping doesn't wait for the next look.
    this.#recheckTimer.unref();
    this.#stopListening = [library.onBackOnline(() => this.wake())];
    this.wake();
  }

  /**
   * Looks for notes to apply: call it whenever one may have become ready, such as when notes
   * arrive, an upload completes or the library comes back online.
   */
  wake(): void {
    if (this.#isClosed) {
      return;
    }
    this.#isWanted = true;
    this.#run.run().catch((error: unknown) => {
      log('applying notes failed: %s', errorMessage(error));
    });
  }

  /** Whether `pause` holds the notes back. */
  get isPaused(): boolean {
    return this.#isPaused;
  }

  /** Applies no more notes until `resume`, and resolves once the one under way is done. */
  async pause(): Promise<void> {
    this.#isPaused = true;
    await this.whenIdle().catch(() => null);
  }

  /** Applies notes again, with those that arrived meanwhile. */
  resume(): void {
    this.#isPaused = false;
    this.wake();
  }

  /** Resolves once no notes are being applied. */
  async whenIdle(): Promise<void> {
    await this.#run.underWay;
  }

  /** Why the device's next note isn't applied yet, or that nothing of it waits. */
  waitOf(deviceId: string): NoteWait {
    return this.#waits.get(deviceId) ?? waitOfNextNote(findNextNote(this.#db, deviceId));
  }

  async close(): Promise<void> {
    this.#isClosed = true;
    clearInterval(this.#recheckTimer);
    for (const stop of this.#stopListening) {
      stop();
    }
    await this.whenIdle().catch(() => null);
  }

  get #isStopped(): boolean {
    return this.#isPaused || this.#isClosed;
  }

  async #applyWhileWanted(): Promise<void> {
    while (this.#isWanted && !this.#isStopped) {
      this.#isWanted = false;
      await this.#applyEveryDevicesNotes();
    }
  }

  /** Applies a note from each device in turn, until every device's next note is held. */
  async #applyEveryDevicesNotes(): Promise<void> {
    let anyEnded = true;
    while (anyEnded && !this.#isStopped) {
      anyEnded = false;
      for (const deviceId of listDevicesWithNotes(this.#db)) {
        if (this.#isStopped) {
          return;
        }
        const turn = await this.#takeTurnOf(deviceId).catch((error: unknown) =>
          failedTurn(deviceId, error),
        );
        if (turn.kind === 'held') {
          this.#waits.set(deviceId, turn.wait);
        }
        anyEnded ||= turn.kind === 'ended';
      }
    }
  }

  /** Takes the device's next note's turn. Async, so a failure anywhere in it rejects. */
  async #takeTurnOf(deviceId: string): Promise<TurnEnd> {
    this.#waits.delete(deviceId);
    const next = findNextNote(this.#db, deviceId);
    if (next.kind !== 'next') {
      return { kind: 'held', wait: waitOfNextNote(next) };
    }
    return await this.#takeTurn(next.note);
  }

  async #takeTurn(stored: StoredNote): Promise<TurnEnd> {
    const note = readStoredNote(stored);
    if (!(await this.#library.checkOnline())) {
      return { kind: 'held', wait: { kind: 'library-offline' } };
    }
    if (!stored.applyStarted) {
      markApplyStarted(this.#db, stored.opId);
    }
    const context: ApplyContext = {
      db: this.#db,
      library: this.#library,
      wasInterrupted: stored.applyStarted,
    };
    return this.#endOrHold(stored, note, await this.#applyOrExplain(context, note));
  }

  /**
   * Applies the note's edit. A failure while the folder is away holds the note for later; any
   * other sets it aside with the reason, so one note the host can't apply never stops its device.
   */
  async #applyOrExplain(context: ApplyContext, note: Note): Promise<EditOutcome> {
    try {
      return await applyEdit(context, note);
    } catch (error) {
      if (!(await this.#library.checkOnline())) {
        return waitFor({ kind: 'library-offline' });
      }
      log('could not apply note %s: %s', note.opId, errorMessage(error));
      return setAside('cannot-apply', errorMessage(error));
    }
  }

  /** Ends the note's turn with its outcome, or holds it. */
  async #endOrHold(stored: StoredNote, note: Note, outcome: EditOutcome): Promise<TurnEnd> {
    switch (outcome.kind) {
      case 'wait': {
        if (outcome.fileChanges.length > 0) {
          this.#log.addEarlierOutsideChanges(outcome.fileChanges);
          runHostTransaction(this.#db, () => this.#log.add(outcome.fileChanges));
        }
        return { kind: 'held', wait: outcome.wait };
      }
      case 'done': {
        const change = await this.#library.catalogChange();
        this.#log.addEarlierOutsideChanges(outcome.records.fileChanges);
        runHostTransaction(this.#db, () => {
          keepEditRecords(this.#db, note, outcome.records);
          this.#log.add(outcome.records.fileChanges);
          const result = {
            change,
            opId: note.opId,
            outcome: outcome.outcome,
            sequence: note.sequence,
          };
          insertNoteResult(this.#db, { deviceId: note.deviceId, result });
          finishNoteTurn(this.#db, stored);
        });
        return { kind: 'ended' };
      }
      default: {
        return outcome satisfies never;
      }
    }
  }
}

/**
 * A turn that failed in a way the host didn't expect, such as a note that no longer reads or a
 * catalog that couldn't be read: only its device is held, so the other devices' notes go on, and
 * it is tried again at the next look.
 */
function failedTurn(deviceId: string, error: unknown): TurnEnd {
  log('applying the next note of %s failed: %s', deviceId, errorMessage(error));
  return { kind: 'held', wait: { detail: errorMessage(error), kind: 'failed' } };
}
