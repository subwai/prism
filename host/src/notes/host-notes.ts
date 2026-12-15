import type { HostDatabase } from '#database/open';
import type { NotesLibrary } from '#notes/applying/notes-library';
import { NoteApplier } from '#notes/note-applier';
import { HostWriting } from '#notes/writing/host-writing';
import { isRewrittenWholeInPlace, type ListedFileState } from '#notes/writing/whole-rewrite';

/**
 * What a primary host does with devices' notes: it applies them to its library, unless its
 * writing is paused. Only a primary has one, as no other host writes into its library.
 */
export class HostNotes {
  readonly writing: HostWriting;
  readonly applier: NoteApplier;
  readonly #nowMs: () => number;
  readonly #closeApplyJournal: () => void;

  constructor(options: {
    db: HostDatabase;
    library: NotesLibrary;
    nowMs: () => number;
    /** Closes the library's apply journal, which only the applier's writes open on a host. */
    closeApplyJournal: () => void;
  }) {
    const { closeApplyJournal, ...applying } = options;
    this.#nowMs = options.nowMs;
    this.#closeApplyJournal = closeApplyJournal;
    this.writing = new HostWriting(options.db);
    this.applier = new NoteApplier({ ...applying, writing: this.writing });
  }

  /**
   * Pauses writing if a photo the watcher saw change was rewritten whole in place, by how the
   * catalog listed it before and after; see `whole-rewrite.ts`.
   */
  checkForWholeRewrites(photos: readonly ChangedPhoto[]): void {
    const rewritten = photos.find(({ before, after }) => isRewrittenWholeInPlace(before, after));
    if (rewritten) {
      this.writing.pause({ nowMs: this.#nowMs(), path: rewritten.path });
    }
  }

  /** Stops applying notes, once the one under way is done, and closes the apply journal. */
  async close(): Promise<void> {
    await this.applier.close();
    this.#closeApplyJournal();
  }
}

/** A photo the watcher saw change, as the catalog listed it before and after. */
export interface ChangedPhoto {
  path: string;
  before: ListedFileState;
  after: ListedFileState;
}
