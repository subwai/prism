import { type HostDatabase, runHostTransaction } from '#database/open';
import type { ApplyContext } from '#notes/applying/apply-context';
import { applyEdit } from '#notes/applying/apply-edit';
import { type EditOutcome, setAside, waitFor } from '#notes/applying/edit-outcome';
import { keepEditRecords } from '#notes/applying/edit-records';
import type { NotesLibrary } from '#notes/applying/notes-library';
import { findNextNote, finishNoteTurn, waitOfNextNote } from '#notes/device-sequence';
import { HeldNotes } from '#notes/held-notes';
import { checkNoteGates } from '#notes/note-gates';
import { readStoredNote } from '#notes/read-stored-note';
import type { PendingChange } from '#operations/pending-change';
import { addChangesToLog } from '#operations/waiting-changes';
import { insertNoteResult } from '#repositories/note-results';
import { listDevicesWithNotes, markApplyStarted, type StoredNote } from '#repositories/notes';
import { debug, errorMessage, JoinableRun } from '@prism/shared';
import type { FailedDevice, Note, NoteWait, OwnerQuestion } from '@prism/sync';

const log = debug('host:notes');

// Applies the notes devices sent, each device's in the order it made them, one note at a time.
// Each note's turn goes:
//
// 1. Take the device's next note in its unbroken run; see `device-sequence.ts`.
// 2. Hold it while the host's writing is paused, while its clock is more than a day ahead, or
//    while it moves or renames more than about 500 items and no owner has confirmed it; see
//    `owner-confirmation.ts`. Hold it, too, while the library's folder can't be reached.
// 3. Record that its write is starting, then apply it to the files and the catalog, by the merge
//    rules; see `applying/`. Every write into an original goes through the safe writer. A note
//    a crash cut off is applied again at the next start, knowing it was interrupted.
// 4. In one transaction, keep its result for its device, the clocks and file states the merge
//    rules need later, and end its turn, which deletes the note.
//
// Devices take turns, a note each, so one device's long run doesn't hold up another's.

/** How often notes held for their clock or a missing upload are looked at again. */
const RECHECK_INTERVAL_MS = 10 * 60 * 1000;

/** What a `NoteApplier` works with. */
export interface NoteApplierOptions {
  db: HostDatabase;
  library: NotesLibrary;
  nowMs: () => number;
  onChangesToLog: () => void;
  ownerConfirmationLimit?: number;
}

/** How one note's turn went: it ended with a result, or the note is held, and why. */
type TurnEnd = { kind: 'ended' } | { kind: 'held'; wait: NoteWait; question: OwnerQuestion | null };

/** Applies the notes devices sent; see the top of this file. */
export class NoteApplier {
  readonly #db: HostDatabase;
  readonly #library: NotesLibrary;
  readonly #nowMs: () => number;
  readonly #onChangesToLog: () => void;
  readonly #ownerConfirmationLimit?: number;
  readonly #run = new JoinableRun(() => this.#applyWhileWanted());
  readonly #held = new HeldNotes();
  readonly #recheckTimer: NodeJS.Timeout;
  /** Stop hearing of the changes that may let held notes be applied. */
  readonly #stopListening: (() => void)[];
  /** Whether something changed since the run under way began, so it runs once more. */
  #isWanted = false;
  #isPaused = false;
  #isClosed = false;

  constructor({ db, library, nowMs, onChangesToLog, ownerConfirmationLimit }: NoteApplierOptions) {
    this.#db = db;
    this.#onChangesToLog = onChangesToLog;
    this.#ownerConfirmationLimit = ownerConfirmationLimit;
    this.#library = library;
    this.#nowMs = nowMs;
    this.#recheckTimer = setInterval(() => this.wake(), RECHECK_INTERVAL_MS);
    // A host that is stopping doesn't wait for the next look.
    this.#recheckTimer.unref();
    this.#stopListening = [library.onBackOnline(() => this.wake())];
    this.wake();
  }

  /**
   * Looks for notes to apply: call it whenever one may have become ready, such as when notes
   * arrive, an upload completes, the library comes back online or an owner answers.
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
    return this.#held.waitOf(deviceId) ?? waitOfNextNote(findNextNote(this.#db, deviceId));
  }

  /** The held notes an owner can answer: too many items, or a clock too far ahead. */
  ownerQuestions(): OwnerQuestion[] {
    return this.#held.questions();
  }

  /** The devices whose next note failed to apply, which an owner sees. */
  failedDevices(): FailedDevice[] {
    return this.#held.failedDevices();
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
          this.#held.hold(deviceId, turn);
        }
        anyEnded ||= turn.kind === 'ended';
      }
    }
  }

  /** Takes the device's next note's turn. Async, so a failure anywhere in it rejects. */
  async #takeTurnOf(deviceId: string): Promise<TurnEnd> {
    this.#held.release(deviceId);
    const next = findNextNote(this.#db, deviceId);
    if (next.kind !== 'next') {
      return { kind: 'held', question: null, wait: waitOfNextNote(next) };
    }
    return await this.#takeTurn(next.note);
  }

  async #takeTurn(stored: StoredNote): Promise<TurnEnd> {
    const note = readStoredNote(stored);
    const gate = checkNoteGates({
      library: this.#library,
      note,
      nowMs: this.#nowMs(),
      ownerConfirmationLimit: this.#ownerConfirmationLimit,
      stored,
    });
    switch (gate.kind) {
      case 'held': {
        const question = gate.question && questionAbout(stored, note, gate.question);
        return { kind: 'held', question, wait: gate.wait };
      }
      case 'ended': {
        return this.#endOrHold(stored, note, gate.outcome);
      }
      case 'go-ahead': {
        break;
      }
      default: {
        return gate satisfies never;
      }
    }
    if (!(await this.#library.checkOnline())) {
      return { kind: 'held', question: null, wait: { kind: 'library-offline' } };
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
          runHostTransaction(this.#db, () => this.#addToLog(outcome.fileChanges));
          this.#onChangesToLog();
        }
        return { kind: 'held', question: null, wait: outcome.wait };
      }
      case 'done': {
        const change = await this.#library.catalogChange();
        runHostTransaction(this.#db, () => {
          keepEditRecords(this.#db, note, outcome.records);
          this.#addToLog(outcome.records.fileChanges);
          const result = {
            change,
            opId: note.opId,
            outcome: outcome.outcome,
            sequence: note.sequence,
          };
          insertNoteResult(this.#db, { deviceId: note.deviceId, result });
          finishNoteTurn(this.#db, stored);
        });
        if (outcome.records.fileChanges.length > 0) {
          this.#onChangesToLog();
        }
        return { kind: 'ended' };
      }
      default: {
        return outcome satisfies never;
      }
    }
  }

  /** Leaves what a note changed in the library's files waiting for the operation log. */
  #addToLog(changes: PendingChange[]): void {
    addChangesToLog(this.#db, { changes, readyAtMs: this.#nowMs(), source: 'prism' });
  }
}

/**
 * A turn that failed in a way the host didn't expect, such as a note that no longer reads or a
 * catalog that couldn't be read: only its device is held, so the other devices' notes go on, and
 * it is tried again at the next look.
 */
function failedTurn(deviceId: string, error: unknown): TurnEnd {
  log('applying the next note of %s failed: %s', deviceId, errorMessage(error));
  return { kind: 'held', question: null, wait: { detail: errorMessage(error), kind: 'failed' } };
}

/** The question an owner sees about a held note. */
function questionAbout(
  stored: StoredNote,
  note: Note,
  question: Pick<OwnerQuestion, 'decisions' | 'itemCount' | 'waiting'>,
): OwnerQuestion {
  return {
    ...question,
    deviceId: stored.deviceId,
    noteKind: note.edit.kind,
    opId: stored.opId,
    sequence: stored.sequence,
  };
}
