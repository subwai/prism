import type { OutboxState } from '#database/connections';
import type { CatalogMeta } from '#repositories/catalog-meta';
import type { UnreadPhoto } from '#repositories/entries/details';
import type { UnreadAdjustments } from '#repositories/entry-adjustments';
import type { LastFolderRead } from '#repositories/indexed-folders';
import type { SettledAdd, UnfiledAdd } from '#repositories/outbox/adds';
import type { OutboxNote } from '#repositories/outbox/notes';
import type { SetAsideNote } from '#repositories/outbox/set-aside-notes';
import type { PruneRemovedRowsResult } from '#services/catch-up/prune-tombstones';
import type { CatchUpApplyResult, CatchUpPage } from '#services/catch-up/types';
import type { PhotoFile } from '#services/details/reusable-details';
import type { OutboxSummary } from '#services/outbox/note-results';
import type { AddedFile, NoteSigner, OutboxEdit } from '#services/outbox/write-notes';
import type { BuildSnapshotOptions, SnapshotMetadata } from '#services/snapshots/build-snapshot';
import type { ViewOrder } from '#services/views/catalog-views';
import type { FolderBeforeRead } from '#services/walks/walk-reads';
import type { CatalogWrite } from '#services/writes/write-catalog';
import type { TreeChanges } from '#services/writes/write-result';
import type { BusyChange } from '#threads/busy-change';
import type { DetailsProgress, ForgetProgress, Rating } from '@prism/shared';
import type { NoteResult } from '@prism/sync';

/** What the catalog's writer answers. */
export interface CatalogWriterAPI {
  /** The library's number in the catalog. The reader needs it to start. */
  library: () => number;
  write: (writes: CatalogWrite[]) => void;
  /**
   * Applies host catch-up pages in 4096-row transactions with triggers suppressed, invalidating
   * `tree_listings` (rebuilt once writes go quiet) and deferring view rebuilds until the whole
   * catch-up finishes.
   */
  applyCatchUpPages: (pages: CatchUpPage[]) => CatchUpApplyResult;
  /** Prunes `removed_rows` tombstones older than 90 days and raises `minRetainedChangeNumber`. */
  pruneRemovedRows: (nowMs?: number) => PruneRemovedRowsResult;
  /** Rotates `catalog_meta.epoch`, forcing clients to fetch a fresh snapshot. */
  rotateEpoch: () => CatalogMeta;
  /** Builds a zstd-compressed catalog snapshot via `VACUUM INTO`. */
  buildSnapshot: (options: BuildSnapshotOptions) => Promise<SnapshotMetadata>;
  /**
   * Starts forgetting every photo's details, a batch at a time, so each is read again. One
   * already under way starts over.
   */
  forgetDetails: () => void;
  /**
   * What the catalog keeps of the last reads of `directoryId` and every folder inside it, for a
   * walk of them; see `lastReadsToWalk`.
   */
  lastReadsToWalk: (directoryId: string) => LastFolderRead[];
  /** What the catalog has of `directoryId` before a read of it; see `FolderBeforeRead`. */
  folderBeforeRead: (directoryId: string) => FolderBeforeRead;
  photosToRead: (limit: number) => UnreadPhoto[];
  /** Up to `limit` entries whose adjustments have yet to be read, numbered after `after`. */
  unreadAdjustments: (after: number, limit: number) => UnreadAdjustments[];
  /**
   * Reuses details the catalog already read for `photos`, from before a move or from another
   * library; see `findReusableDetails`. Returns the IDs of the photos it had none for, whose
   * files still have to be read.
   */
  reuseDetails: (photos: PhotoFile[]) => string[];
  /**
   * Leaves the photos numbered `entries` out of `photosToRead` until a read lists them again. The
   * details reader skips photos whose details failed while the share was offline: they stay unread
   * in the catalog, so a later session tries them again.
   */
  skip: (entries: number[]) => void;
  /**
   * Stores the rating of an entry that can't keep one in its own file, such as a folder or a
   * video. `null` removes it.
   */
  rate: (id: string, rating: Rating | null) => void;
  /**
   * Moves an entry's rows and stored ratings, and those of everything inside it, after the app
   * renamed or moved it. Returns `false` if the catalog can't move the rows, and then leaves them
   * as they are; see `moveInCatalog`.
   */
  move: (from: string, to: string) => boolean;
  /** Moves the stored ratings of an entry, and of everything inside it, as it is renamed. */
  moveRatings: (from: string, to: string) => void;
  /**
   * Counts the library's photos and how many have their details read, then keeps the count
   * current and reports it as it changes; see `keepDetailsCount`. The client calls it once the
   * reader has started, because counting reads every photo's row, which takes a second from a
   * cold disk. It is called again after another connection forgot every photo's details.
   */
  countDetails: () => void;
  /** The open views' orders, most recently used first, which `photosToRead` follows. */
  useOrders: (orders: ViewOrder[]) => void;
  /**
   * Every folder of the library, as the text of a `SerializedTreeListing`: the stored one, or one
   * built now. It is built here rather than on the reader, so the window's reads never wait for it.
   */
  listWholeTree: () => string;
  /**
   * Stores the whole tree's listing now if none is stored, rather than once writes go quiet. The
   * app calls it as it quits: a quit within those seconds of a walk's last write would otherwise
   * leave the next launch to build the listing, which took 3 s on a cold disk.
   */
  storeTreeListingNow: () => void;
}

/**
 * What the writer's thread answers of a host connection's outbox, beside the writer's own calls;
 * see `OutboxWriter`. Each but `outboxState` throws on a catalog without an outbox, or with one a
 * newer build wrote.
 */
export interface CatalogOutboxAPI {
  /**
   * Whether the catalog has an outbox this build uses. One a newer build wrote is left as it is:
   * nothing shows over the catalog and every other call here throws, so the app asks to update
   * Prism to see and send the notes waiting in it.
   */
  outboxState: () => OutboxState;
  /**
   * Stores a note of an edit made through a host connection in the outbox, numbered and signed by
   * `signer`, so the edit shows at once and across restarts until the catalog holds it.
   */
  addNote: (options: { signer: NoteSigner; edit: OutboxEdit }) => OutboxNote;
  /** Stores a file added on this Mac in the outbox, with its note; see `addNote`. */
  addFile: (options: { signer: NoteSigner; file: AddedFile }) => OutboxNote;
  /**
   * Up to `limit` notes the primary host has not confirmed, numbered after `afterSequence`,
   * oldest first, to send in order.
   */
  notesToSend: (options: { afterSequence: number; limit: number }) => OutboxNote[];
  /**
   * The sequence number up to which the outbox holds the primary host's results; the next look
   * asks for those after it.
   */
  noteResultsThrough: () => number;
  /**
   * Records the primary host's results of notes, in order with no gaps: confirms them, marks
   * filed adds filed and keeps set-aside notes to show. Returns the files waiting on this Mac
   * that are no longer needed, for the caller to delete.
   */
  recordNoteResults: (results: NoteResult[]) => string[];
  /** Up to `limit` added files the primary host has not filed yet, oldest first, to upload. */
  addsToUpload: (limit: number) => UnfiledAdd[];
  /** The notes the primary host set aside that the user hasn't dismissed, oldest first. */
  setAsideNotes: () => SetAsideNote[];
  /** Forgets the set-aside notes `opIds`, once the user has dismissed them. */
  dismissSetAsideNotes: (opIds: string[]) => void;
  /** What waits in the outbox, as the activity panel shows it. */
  outboxSummary: () => OutboxSummary;
  /** Removes the adds the catalog now holds; returns where their files wait on this Mac. */
  dropSettledAdds: () => SettledAdd[];
}

/**
 * What the writer sends without being asked:
 * - a write committed, with whether it changed only photos' details (`onlyDetails`), how many of
 *   the library's photos are still `unread` once counted, and what changed in the tree;
 * - a large job started or stopped (`BusyChange`);
 * - how many of the library's photos have their details read, when that changes;
 * - how far forgetting every photo's details has got, and when it is done.
 */
export type WriterEvent =
  | ({ kind: 'changed'; onlyDetails: boolean; unread: number | undefined } & TreeChanges)
  | BusyChange
  | { kind: 'details'; details: DetailsProgress }
  /** How far forgetting every photo's details has got, after each batch. */
  | { kind: 'forgetting'; progress: ForgetProgress }
  /** Forgetting every photo's details is done. */
  | { kind: 'detailsForgotten' };
