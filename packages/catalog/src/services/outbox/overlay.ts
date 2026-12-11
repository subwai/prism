import { type CatalogDatabase, catalogDatabase } from '#database/catalog-database';
import type { CatalogConnections } from '#database/connections';
import {
  type PendingAdd,
  pendingAddAt,
  pendingAddsByNumber,
  pendingAddsIn,
} from '#repositories/outbox/adds';
import {
  type PendingCatalogEdit,
  pendingCatalogEdits,
  pendingEditsAt,
  type PendingEntryEdit,
  pendingFolderEdits,
  pendingTrashedEntries,
} from '#repositories/outbox/note-entries';
import { kindOf } from '#repositories/queries/codes';
import { entryId, placeOf } from '#repositories/queries/entry-ids';
import { idsAbove, type IdSeparator } from '#repositories/queries/library-paths';
import type { Scope } from '#repositories/queries/scope';
import type { PhotoEntry, Rating } from '@prism/shared';

// A scope is the folders a view or query covers: one folder, or it and every folder inside it.

/**
 * The overlay is what reads lay over a host connection's catalog: the edits and added files of
 * this Mac that the host's catalog doesn't hold yet, from the outbox beside it. Reads never patch
 * what they showed before: an outbox write bumps the catalog's version like any other write, and
 * views and the tree read again, through the overlay.
 */

/** What pending notes change of one entry: the latest of each kind of edit. */
export interface PendingEdits {
  /** The rating to show, or `null` to show none; `undefined` if no note rates the entry. */
  rating?: Rating | null;
  /** The name to show; `undefined` if no note renames the entry. */
  name?: string;
  /** Whether a note moves it to the Trash. */
  isTrashed: boolean;
}

/** What views lay over their orders and filters, of the whole library. */
export interface ViewChanges {
  /** Pending ratings by entry number; `null` clears one. */
  ratings: Map<number, Rating | null>;
  /** Pending renames, the latest of each entry. */
  renamed: PendingCatalogEdit[];
  /** The entries pending Trash notes take, with everything inside folders among them. */
  trashed: number[];
}

/** The overlay of a catalog; see the top of this file. */
export interface Overlay {
  /** What pending notes change of the entries at `ids`, by ID, leaving out those they don't. */
  editsAt: (ids: readonly string[]) => Map<string, PendingEdits>;
  /** The folders pending notes rename or move to the Trash, by ID, for the tree. */
  folderEdits: () => Map<string, PendingEdits>;
  /** What views of the library lay over their orders and filters; see `ViewChanges`. */
  viewChanges: () => ViewChanges;
  /** The pending adds into `scope`'s folders. */
  addsIn: (scope: Scope) => PendingAdd[];
  /** The pending adds that views number `numbers`, as entries, by that number. */
  addsByNumber: (numbers: readonly number[]) => Map<number, PhotoEntry>;
  /** The pending add at `id`, as an entry, if one waits there. */
  addAt: (id: string) => PhotoEntry | null;
  /** The IDs of the folders the entry `id` is inside, nearest first, up to `.`. */
  idsAbove: (id: string) => string[];
}

/** The overlay of a catalog with no outbox, such as a share's or Prism Host's own. */
export const NO_OVERLAY: Overlay = {
  addAt: () => null,
  addsByNumber: () => new Map(),
  addsIn: () => [],
  editsAt: () => new Map(),
  folderEdits: () => new Map(),
  idsAbove: () => [],
  viewChanges: () => ({ ratings: new Map(), renamed: [], trashed: [] }),
};

/** The number views give the pending add numbered `add`, below every catalog entry's. */
export function viewNumberOfAdd(add: number): number {
  return -add;
}

/** A pending add as the window shows it: a file of the folder it goes into, with no details. */
function entryOfAdd({ folderPath, kind, modifiedMs, name, size }: PendingAdd): PhotoEntry {
  return {
    id: entryId(folderPath, name),
    kind: kindOf(kind),
    metadata: { accessedMs: modifiedMs, createdMs: modifiedMs, modifiedMs, size },
    name,
    parentId: folderPath,
  };
}

/** Folds `edits`, in any order, into the latest edits of each entry, by ID. */
function latestEdits(edits: PendingEntryEdit[]): Map<string, PendingEdits> {
  const latest = new Map<string, PendingEdits>();
  for (const edit of edits.toSorted((left, right) => left.sequence - right.sequence)) {
    const id = entryId(edit.folderPath, edit.name);
    const found = latest.get(id) ?? { isTrashed: false };
    switch (edit.kind) {
      case 'rating': {
        found.rating = edit.rating;
        break;
      }
      case 'name': {
        found.name = edit.newName;
        break;
      }
      case 'trash': {
        found.isTrashed = true;
        break;
      }
      default: {
        edit satisfies never;
      }
    }
    latest.set(id, found);
  }
  return latest;
}

/** The latest of `edits` of each entry, in any order. */
function latestOfEach(edits: PendingCatalogEdit[]): PendingCatalogEdit[] {
  const latest = new Map<number, PendingCatalogEdit>();
  for (const edit of edits) {
    const found = latest.get(edit.entry);
    if (!found || found.sequence < edit.sequence) {
      latest.set(edit.entry, edit);
    }
  }
  return [...latest.values()];
}

/**
 * The overlay of the catalog of `library` on `db`, which has its outbox attached, and joins the
 * names in its folders' paths with `separator`.
 */
function outboxOverlay(
  db: CatalogDatabase,
  { library, separator }: { library: number; separator: IdSeparator },
): Overlay {
  return {
    addAt(id) {
      const add = pendingAddAt(db, library, folderAndName(id));
      return add && entryOfAdd(add);
    },
    addsByNumber(numbers) {
      const adds = pendingAddsByNumber(
        db,
        library,
        numbers.map((number) => viewNumberOfAdd(number)),
      );
      return new Map(adds.map((add) => [viewNumberOfAdd(add.add), entryOfAdd(add)]));
    },
    addsIn: (scope) => pendingAddsIn(db, library, scope),
    editsAt: (ids) =>
      latestEdits(
        pendingEditsAt(
          db,
          ids.map((id) => folderAndName(id)),
        ),
      ),
    folderEdits: () => latestEdits(pendingFolderEdits(db)),
    idsAbove: (id) => idsAbove(id, separator),
    viewChanges() {
      const ratings = latestOfEach(pendingCatalogEdits(db, library, 'rating'));
      return {
        ratings: new Map(ratings.map(({ entry, rating }) => [entry, rating])),
        renamed: latestOfEach(pendingCatalogEdits(db, library, 'name')),
        trashed: pendingTrashedEntries(db, { library, separator }),
      };
    },
  };
}

/** Where the entry at `id` is, as the outbox keeps it. */
function folderAndName(id: string) {
  const { parentId, name } = placeOf(id);
  return { folderPath: parentId, name };
}

/** The overlay of the catalog of `library` read through `connections`. */
export function overlayOf(connections: CatalogConnections, library: number): Overlay {
  // A newer build's outbox is never attached, so it lays nothing over the catalog.
  if (connections.kind === 'standalone' && connections.outbox.kind === 'ready') {
    const separator = connections.outbox.idSeparator;
    return outboxOverlay(catalogDatabase(connections.index), { library, separator });
  }
  return NO_OVERLAY;
}
