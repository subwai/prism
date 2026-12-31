import type { CatalogDatabase } from '#database/catalog-database';
import { countEntries } from '#repositories/entries/entries';
import { changedEntriesSince, type SyncEntryRow } from '#repositories/entries/sync-entries';
import {
  changedEntryAdjustmentsSince,
  type SyncEntryAdjustmentRow,
} from '#repositories/entry-adjustments';
import { changedEntryTagsSince, type SyncEntryTagRow } from '#repositories/entry-tags';
import { changedFolderRatingsSince, type SyncFolderRatingRow } from '#repositories/folder-ratings';
import { changedFoldersSince, type SyncFolderRow } from '#repositories/folders';
import {
  changedIndexedFoldersSince,
  type SyncIndexedFolderRow,
} from '#repositories/indexed-folders';
import { changedLibrarySummarySince } from '#repositories/libraries';
import { removedRowsSince, type SyncRemovedRow } from '#repositories/removed-rows';
import {
  type ClientPosition,
  readMetaOrEmpty,
  reasonForSnapshot,
} from '#services/catch-up/client-position';
import {
  CATCH_UP_PAGE_SIZE,
  type CatchUpCursor,
  type CatchUpPageResult,
} from '#services/catch-up/types';

/** Options for reading one paged slice of host changes since a client's change number. */
export interface ReadChangesOptions extends ClientPosition {
  /** Upper bound change number frozen from the first page of a multi-page catch-up. */
  upToChangeNumber?: number;
  /** Resume cursor returned by the previous page. */
  cursor?: CatchUpCursor;
  /** Maximum rows returned across all sections in one page (default 4096). */
  limit?: number;
}

const SECTION_ORDER: readonly CatchUpCursor['section'][] = [
  'folders',
  'entries',
  'entryTags',
  'entryAdjustments',
  'folderRatings',
  'indexedFolders',
  'removedRows',
];

interface PageAccumulator {
  entries: SyncEntryRow[];
  entryAdjustments: SyncEntryAdjustmentRow[];
  entryTags: SyncEntryTagRow[];
  folderRatings: SyncFolderRatingRow[];
  folders: SyncFolderRow[];
  hasMore: boolean;
  indexedFolders: SyncIndexedFolderRow[];
  lastCursor: CatchUpCursor | null;
  nextCursor: CatchUpCursor | null;
  remaining: number;
  removedRows: SyncRemovedRow[];
}

function takeSectionRows<Row>(
  rows: Row[],
  target: Row[],
  state: PageAccumulator,
  cursorFor: (row: Row) => CatchUpCursor,
): void {
  if (state.remaining === 0) {
    if (rows.length > 0) {
      state.hasMore = true;
      state.nextCursor = state.lastCursor;
    }
    return;
  }
  const overflow = rows.length > state.remaining;
  const kept = overflow ? rows.slice(0, state.remaining) : rows;
  target.push(...kept);
  state.remaining -= kept.length;
  const tail = kept.at(-1);
  if (tail) {
    state.lastCursor = cursorFor(tail);
  }
  if (overflow) {
    state.hasMore = true;
    state.nextCursor = state.lastCursor;
  }
}

function cursorForSection<Section extends CatchUpCursor['section']>(
  cursor: CatchUpCursor | undefined,
  section: Section,
): Extract<CatchUpCursor, { section: Section }> | undefined {
  return cursor?.section === section
    ? (cursor as Extract<CatchUpCursor, { section: Section }>)
    : undefined;
}

function readSection(
  db: CatalogDatabase,
  library: number,
  section: CatchUpCursor['section'],
  params: {
    cursor?: CatchUpCursor;
    sinceChangeNumber: number;
    toChangeNumber: number;
    state: PageAccumulator;
  },
): void {
  const { cursor, sinceChangeNumber, state, toChangeNumber } = params;
  const range = {
    limit: state.remaining === 0 ? 1 : state.remaining + 1,
    sinceChangeNumber,
    upToChangeNumber: toChangeNumber,
  };

  switch (section) {
    case 'folders': {
      const rows = changedFoldersSince(db, library, {
        ...range,
        after: cursorForSection(cursor, 'folders'),
      });
      takeSectionRows(rows, state.folders, state, (row) => ({
        changeNumber: row.changeNumber,
        folder: row.folder,
        section: 'folders',
      }));
      break;
    }
    case 'entries': {
      const rows = changedEntriesSince(db, library, {
        ...range,
        after: cursorForSection(cursor, 'entries'),
      });
      takeSectionRows(rows, state.entries, state, (row) => ({
        changeNumber: row.changeNumber,
        entry: row.entry,
        section: 'entries',
      }));
      break;
    }
    case 'entryTags': {
      const rows = changedEntryTagsSince(db, library, {
        ...range,
        after: cursorForSection(cursor, 'entryTags'),
      });
      takeSectionRows(rows, state.entryTags, state, (row) => ({
        changeNumber: row.changeNumber,
        entry: row.entry,
        section: 'entryTags',
        tag: row.tag,
      }));
      break;
    }
    case 'entryAdjustments': {
      const rows = changedEntryAdjustmentsSince(db, library, {
        ...range,
        after: cursorForSection(cursor, 'entryAdjustments'),
      });
      takeSectionRows(rows, state.entryAdjustments, state, (row) => ({
        changeNumber: row.changeNumber,
        entry: row.entry,
        section: 'entryAdjustments',
      }));
      break;
    }
    case 'folderRatings': {
      const rows = changedFolderRatingsSince(db, library, {
        ...range,
        after: cursorForSection(cursor, 'folderRatings'),
      });
      takeSectionRows(rows, state.folderRatings, state, (row) => ({
        changeNumber: row.changeNumber,
        path: row.path,
        section: 'folderRatings',
      }));
      break;
    }
    case 'indexedFolders': {
      const rows = changedIndexedFoldersSince(db, library, {
        ...range,
        after: cursorForSection(cursor, 'indexedFolders'),
      });
      takeSectionRows(rows, state.indexedFolders, state, (row) => ({
        changeNumber: row.changeNumber,
        directoryId: row.directoryId,
        section: 'indexedFolders',
      }));
      break;
    }
    case 'removedRows': {
      const rows = removedRowsSince(db, library, {
        ...range,
        after: cursorForSection(cursor, 'removedRows'),
      });
      takeSectionRows(rows, state.removedRows, state, (row) => ({
        changeNumber: row.changeNumber,
        id: row.id,
        section: 'removedRows',
      }));
      break;
    }
    default: {
      section satisfies never;
    }
  }
}

/**
 * Reads up to `limit` (default 4096) changed rows across folders, entries, entry tags, folder
 * ratings, indexed folders, and `removed_rows` since `sinceChangeNumber`, using each table's
 * change-number index.
 */
export function readChangesSince(
  db: CatalogDatabase,
  library: number,
  options: ReadChangesOptions,
): CatchUpPageResult {
  const { cursor, limit = CATCH_UP_PAGE_SIZE, sinceChangeNumber, upToChangeNumber } = options;
  const meta = readMetaOrEmpty(db);
  const reason = reasonForSnapshot(meta, options);
  if (reason) {
    return {
      currentChangeNumber: meta.changeNumber,
      epoch: meta.epoch,
      kind: 'requiresSnapshot',
      minRetainedChangeNumber: meta.minRetainedChangeNumber,
      reason,
      schemaVersion: meta.schemaVersion,
    };
  }

  const toChangeNumber =
    upToChangeNumber === undefined
      ? meta.changeNumber
      : Math.min(upToChangeNumber, meta.changeNumber);
  // Only the first page needs `totalEntries` for the client's 10% snapshot threshold check;
  // skipping the count on continuation pages avoids a ~35 ms full index scan per page.
  const totalEntries = cursor ? 0 : countEntries(db, library);
  const librarySummary = cursor
    ? null
    : changedLibrarySummarySince(db, library, sinceChangeNumber, toChangeNumber);

  const state: PageAccumulator = {
    entries: [],
    entryAdjustments: [],
    entryTags: [],
    folderRatings: [],
    folders: [],
    hasMore: false,
    indexedFolders: [],
    lastCursor: cursor ?? null,
    nextCursor: null,
    remaining: Math.max(1, limit),
    removedRows: [],
  };

  const startIndex = cursor ? SECTION_ORDER.indexOf(cursor.section) : 0;
  for (let index = startIndex; index < SECTION_ORDER.length; index += 1) {
    const section = SECTION_ORDER[index];
    if (section) {
      readSection(db, library, section, { cursor, sinceChangeNumber, state, toChangeNumber });
    }
    if (state.hasMore) {
      break;
    }
  }

  return {
    kind: 'page',
    page: {
      entries: state.entries,
      entryAdjustments: state.entryAdjustments,
      entryTags: state.entryTags,
      epoch: meta.epoch,
      folderRatings: state.folderRatings,
      folders: state.folders,
      hasMore: state.hasMore,
      indexedFolders: state.indexedFolders,
      librarySummary,
      nextCursor: state.hasMore ? state.nextCursor : null,
      removedRows: state.removedRows,
      schemaVersion: meta.schemaVersion,
      toChangeNumber,
      totalEntries,
    },
  };
}
