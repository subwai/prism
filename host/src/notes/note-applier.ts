import { type HostDatabase, runHostTransaction } from '#database/open';
import type { ApplyContext } from '#notes/applying/apply-context';
import { applyEdit } from '#notes/applying/apply-edit';
import { type EditOutcome, setAside } from '#notes/applying/edit-outcome';
import { keepEditRecords } from '#notes/applying/edit-records';
import type { NotesLibrary } from '#notes/applying/notes-library';
import { findNextNote, finishNoteTurn, waitOfNextNote } from '#notes/device-sequence';
import { checkNoteGates } from '#notes/note-gates';
import type { HostWriting } from '#notes/writing/host-writing';
import { insertNoteResult } from '#repositories/note-results';
import {
  listDevicesWithNotes,
  markApplyStarted,
  saveOwnerDecision,
  type StoredNote,
} from '#repositories/notes';
import { debug, errorMessage, JoinableRun } from '@prism/shared';
import { type Note, type NoteWait, type OwnerQuestion, readNote } from '@prism/sync';

const log = debug('host:notes');

// Applies the notes devices sent, each device's in the order it made them, one note at a time.
// Each note's turn goes:
//
// 1. Take the device's next note in its unbroken run; see `device-sequence.ts`.
// 2. Hold it while the host's writing is paused, while its clock is more than a day ahead, or
//    while it moves or renames more than about 500 items and no owner has confirmed it; see
//    `owner-confirmation.ts`. Hold it, too, while the library's folder can't be reached.
// 3. Record that its write is starting, then apply it to the files and the catalog, by the merge
//    rules; see `applying/`. Every write into an original goes through the safe writer, whose
//    journal finishes or undoes one a crash cut off, before any note is applied at the next start.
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
  writing: HostWriting;
  nowMs: () => number;
}

/** How one note's turn went: it ended with a result, or the note is held, and why. */
type TurnEnd = { kind: 'ended' } | { kind: 'held'; wait: NoteWait };

/** Applies the notes devices sent; see the top of this file. */
export class NoteApplier {
  readonly #db: HostDatabase;
  readonly #library: NotesLibrary;
  readonly #writing: HostWriting;
  readonly #nowMs: () => number;
  readonly #run = new JoinableRun(() => this.#applyWhileWanted());
  /** Why each device's next note is held, as its last turn found. */
  readonly #holds = new Map<string, NoteWait>();
  /** The held notes that an owner can answer, by device. */
  readonly #questions = new Map<string, OwnerQuestion>();
  readonly #recheckTimer: NodeJS.Timeout;
  /** Stop hearing of the changes that may let held notes be applied. */
  readonly #stopListening: (() => void)[];
  /** Whether something changed since the run under way began, so it runs once more. */
  #isWanted = false;
  /** Whether the writes a crash left unfinished have been finished or undone. */
  #hasRecovered = false;
  #isClosed = false;

  constructor({ db, library, writing, nowMs }: NoteApplierOptions) {
    this.#db = db;
    this.#library = library;
    this.#writing = writing;
    this.#nowMs = nowMs;
    this.#recheckTimer = setInterval(() => this.wake(), RECHECK_INTERVAL_MS);
    // A host that is stopping doesn't wait for the next look.
    this.#recheckTimer.unref();
    this.#stopListening = [
      writing.onChange(() => this.wake()),
      library.onBackOnline(() => this.wake()),
    ];
    // Finishes or undoes the writes a crash left unfinished, then applies the notes that wait.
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

  /** Resolves once no notes are being applied. */
  async whenIdle(): Promise<void> {
    await this.#run.underWay;
  }

  /** Why the device's next note isn't applied yet, or that nothing of it waits. */
  waitOf(deviceId: string): NoteWait {
    const held = this.#holds.get(deviceId);
    if (held) {
      return held;
    }
    return waitOfNextNote(findNextNote(this.#db, deviceId));
  }

  /** The held notes an owner can answer: too many items, or a clock too far ahead. */
  ownerQuestions(): OwnerQuestion[] {
    return [...this.#questions.values()];
  }

  /**
   * Records an owner's word on a held note: apply it, or set it aside. A note held for its clock
   * can only be set aside. Returns whether the host holds the note.
   */
  decide(decision: { opId: string; decision: 'apply' | 'set-aside' }): boolean {
    const found = saveOwnerDecision(this.#db, decision);
    if (found) {
      this.wake();
    }
    return found;
  }

  async close(): Promise<void> {
    this.#isClosed = true;
    clearInterval(this.#recheckTimer);
    for (const stop of this.#stopListening) {
      stop();
    }
    await this.whenIdle().catch(() => null);
  }

  async #applyWhileWanted(): Promise<void> {
    while (this.#isWanted && !this.#isClosed) {
      this.#isWanted = false;
      if (await this.#recoverUnfinishedWrites()) {
        await this.#applyEveryDevicesNotes();
      }
    }
  }

  /** Finishes or undoes the writes a crash left, once; `false` while that can't be done yet. */
  async #recoverUnfinishedWrites(): Promise<boolean> {
    if (!this.#hasRecovered) {
      this.#hasRecovered = await this.#library.recoverUnfinishedWrites();
    }
    return this.#hasRecovered;
  }

  /** Applies a note from each device in turn, until every device's next note is held. */
  async #applyEveryDevicesNotes(): Promise<void> {
    let anyEnded = true;
    while (anyEnded && !this.#isClosed) {
      anyEnded = false;
      for (const deviceId of listDevicesWithNotes(this.#db)) {
        if (this.#isClosed) {
          return;
        }
        const turn = await this.#takeTurnOf(deviceId);
        anyEnded ||= turn.kind === 'ended';
      }
    }
  }

  /** Takes the device's next note's turn, and remembers why it is held if it is. */
  async #takeTurnOf(deviceId: string): Promise<TurnEnd> {
    this.#holds.delete(deviceId);
    this.#questions.delete(deviceId);
    const next = findNextNote(this.#db, deviceId);
    if (next.kind !== 'next') {
      return { kind: 'held', wait: this.waitOf(deviceId) };
    }
    const turn = await this.#takeTurn(next.note);
    if (turn.kind === 'held') {
      this.#holds.set(deviceId, turn.wait);
    }
    return turn;
  }

  async #takeTurn(stored: StoredNote): Promise<TurnEnd> {
    const note = readStoredNote(stored);
    const gate = checkNoteGates({
      isWritingPaused: this.#writing.isPaused,
      library: this.#library,
      note,
      nowMs: this.#nowMs(),
      stored,
    });
    switch (gate.kind) {
      case 'held': {
        if (gate.question) {
          this.#ask(stored, note, gate.question);
        }
        return { kind: 'held', wait: gate.wait };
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

  /** Lists a held note for an owner to answer. */
  #ask(stored: StoredNote, note: Note, question: Pick<OwnerQuestion, 'itemCount' | 'waiting'>) {
    this.#questions.set(stored.deviceId, {
      ...question,
      deviceId: stored.deviceId,
      noteKind: note.edit.kind,
      opId: stored.opId,
      sequence: stored.sequence,
    });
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
        return { kind: 'wait', wait: { kind: 'library-offline' } };
      }
      log('could not apply note %s: %s', note.opId, errorMessage(error));
      return setAside('cannot-apply', errorMessage(error));
    }
  }

  /** Ends the note's turn with its outcome, or holds it. */
  async #endOrHold(stored: StoredNote, note: Note, outcome: EditOutcome): Promise<TurnEnd> {
    switch (outcome.kind) {
      case 'wait': {
        return { kind: 'held', wait: outcome.wait };
      }
      case 'done': {
        const change = await this.#library.catalogChange();
        runHostTransaction(this.#db, () => {
          keepEditRecords(this.#db, note, outcome.records);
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
 * The note a stored one holds. It was read and checked when it arrived, so a note that no longer
 * reads means a bug or a damaged database; it is thrown, and its device's run stops there.
 */
function readStoredNote(stored: StoredNote): Note {
  const read = readNote(JSON.parse(stored.signedNote.noteJson));
  if (read.kind !== 'valid') {
    throw new Error(`The stored note ${stored.opId} no longer reads as a note.`);
  }
  return read.note;
}
