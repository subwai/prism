import type { HostDatabase } from '#database/open';
import type { NotesLibrary } from '#notes/applying/notes-library';

/** What applying one note works with. */
export interface ApplyContext {
  /** The host's database, for the clocks and file states kept of earlier notes. */
  db: HostDatabase;
  library: NotesLibrary;
  /**
   * Whether the host had started writing this note's change when it last stopped, so the change
   * may be in the library already, though its result was never recorded.
   */
  wasInterrupted: boolean;
}
