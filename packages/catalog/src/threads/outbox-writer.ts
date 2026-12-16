import type { CatalogDatabase } from '#database/catalog-database';
import type { CatalogConnections, ConnectedOutbox, OutboxState } from '#database/connections';
import { type SettledAdd, type UnfiledAdd, unfiledAdds } from '#repositories/outbox/adds';
import { type OutboxNote, unconfirmedNotes } from '#repositories/outbox/notes';
import {
  deleteSetAsideNotes,
  listSetAsideNotes,
  type SetAsideNote,
} from '#repositories/outbox/set-aside-notes';
import {
  noteResultsThrough,
  type OutboxSummary,
  recordNoteResults,
  summarizeOutbox,
} from '#services/outbox/note-results';
import { dropSettledAdds, dropSettledNotes } from '#services/outbox/settle';
import {
  type AddedFile,
  addFile,
  addNote,
  type NoteSigner,
  type OutboxEdit,
} from '#services/outbox/write-notes';
import type { TreeChanges } from '#services/writes/write-result';
import type { CatalogOutboxAPI } from '#threads/writer-api';
import type { NoteResult } from '@prism/sync';

const NO_OUTBOX = 'This catalog has no outbox: only a host connection keeps one.';
const NEWER_OUTBOX =
  'This catalog’s outbox was written by a newer version of Prism. Update Prism to see and send its edits.';
const NO_TREE_CHANGE: TreeChanges = { folders: [], tiles: [] };

/** The methods the writer's thread sends to its `OutboxWriter` rather than to the writer. */
export const OUTBOX_METHODS: ReadonlySet<string> = new Set<keyof CatalogOutboxAPI>([
  'addFile',
  'addNote',
  'addsToUpload',
  'dismissSetAsideNotes',
  'dropSettledAdds',
  'noteResultsThrough',
  'notesToSend',
  'outboxState',
  'outboxSummary',
  'recordNoteResults',
  'setAsideNotes',
]);

/** What the outbox's writer works with, from the catalog's writer. */
interface OutboxTarget {
  /** The writer's connection, with the outbox attached; see `attachOutbox`. */
  db: CatalogDatabase;
  library: number;
  /** The catalog's outbox, attached to `db` if this build can read it. */
  outbox: ConnectedOutbox;
  /** Reports a write as the catalog's writer reports its own, so views and the tree read again. */
  report: (changes: TreeChanges) => void;
}

/**
 * Writes a host connection's outbox, on the writer's thread and connection, so its writes queue
 * with the catalog's and never hold up the window's reads. Each write is reported like the
 * catalog's: views and the tree read again, through the overlay.
 */
export class OutboxWriter implements CatalogOutboxAPI {
  constructor(private readonly target: OutboxTarget) {}

  /**
   * Where the outbox's reads and writes go. Throws if the catalog has no outbox, or if a newer build
   * wrote it, which this build never reads or changes.
   */
  #catalog() {
    const { db, library, outbox } = this.target;
    switch (outbox.kind) {
      case 'ready': {
        return { db, library };
      }
      case 'newer': {
        throw new Error(NEWER_OUTBOX);
      }
      case 'none': {
        throw new Error(NO_OUTBOX);
      }
      default: {
        return outbox satisfies never;
      }
    }
  }

  outboxState(): OutboxState {
    const { outbox } = this.target;
    return outbox.kind === 'ready' ? { kind: 'ready' } : outbox;
  }

  #db() {
    return this.#catalog().db;
  }

  addNote({ signer, edit }: { signer: NoteSigner; edit: OutboxEdit }): OutboxNote {
    const added = addNote(this.#catalog(), { edit, nowMs: Date.now(), signer });
    this.target.report({ folders: added.treeFolders, tiles: [] });
    return added.note;
  }

  addFile({ signer, file }: { signer: NoteSigner; file: AddedFile }): OutboxNote {
    const note = addFile(this.#catalog(), { file, nowMs: Date.now(), signer });
    this.target.report(NO_TREE_CHANGE);
    return note;
  }

  notesToSend(options: { afterSequence: number; limit: number }): OutboxNote[] {
    return unconfirmedNotes(this.#db(), options);
  }

  noteResultsThrough(): number {
    return noteResultsThrough(this.#db());
  }

  recordNoteResults(results: NoteResult[]): string[] {
    const unneededFiles = recordNoteResults(this.#db(), { nowMs: Date.now(), results });
    // An add set aside stops showing at once.
    this.target.report(NO_TREE_CHANGE);
    return unneededFiles;
  }

  addsToUpload(limit: number): UnfiledAdd[] {
    return unfiledAdds(this.#db(), limit);
  }

  setAsideNotes(): SetAsideNote[] {
    return listSetAsideNotes(this.#db());
  }

  dismissSetAsideNotes(opIds: string[]): void {
    deleteSetAsideNotes(this.#db(), opIds);
  }

  outboxSummary(): OutboxSummary {
    return summarizeOutbox(this.#db());
  }

  dropSettledAdds(): SettledAdd[] {
    return dropSettledAdds(this.#db());
  }

  /**
   * Removes the notes the catalog holds the changes of now. The catalog's writer calls it as it
   * opens and after each catch-up; it is not among `OUTBOX_METHODS`.
   */
  dropSettledNotes(): void {
    if (this.target.outbox.kind === 'ready') {
      dropSettledNotes(this.target.db);
    }
  }
}

/**
 * The writer of the outbox attached to `connections`, if the catalog has one, having dropped the
 * notes the catalog holds now: it may have caught up while it was closed, as a snapshot swap
 * reopens it. A catalog opened only to read, as one a newer build migrated, changes nothing.
 */
export function openOutboxWriter(
  connections: CatalogConnections,
  target: Omit<OutboxTarget, 'outbox'>,
): OutboxWriter {
  const outbox: ConnectedOutbox =
    connections.kind === 'standalone' ? connections.outbox : { kind: 'none' };
  const writer = new OutboxWriter({ ...target, outbox });
  if (!(connections.kind === 'standalone' && connections.readOnly)) {
    writer.dropSettledNotes();
  }
  return writer;
}
