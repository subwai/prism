import type { CatalogDatabase } from '#database/catalog-database';
import { CATALOG_SYNC_SCHEMA_VERSION, readCatalogMeta } from '#repositories/catalog-meta';
import { countEntries } from '#repositories/entries/entries';
import { changedEntriesSince, type SyncEntryRow } from '#repositories/entries/sync-entries';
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
  CATCH_UP_PAGE_SIZE,
  type CatchUpCursor,
  type CatchUpPageResult,
} from '#services/catch-up/types';

/** Options for reading one paged slice of host changes since a client's change number. */
export interface ReadChangesOptions {
  /** The client's last applied change number. */
  sinceChangeNumber: number;
  /** The epoch the client expects; mismatch immediately returns `requiresSnapshot`. */
  expectedEpoch?: string;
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
  'folderRatings',
  'indexedFolders',
  'removedRows',
];

function readMetaOrEmpty(db: CatalogDatabase) {
  return (
    readCatalogMeta(db) ?? {
      changeNumber: 0,
      epoch: '',
      minRetainedChangeNumber: 0,
      schemaVersion: CATALOG_SYNC_SCHEMA_VERSION,
    }
  );
}

interface PageAccumulator {
  entries: SyncEntryRow[];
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
  const fetchLimit = state.remaining === 0 ? 1 : state.remaining + 1;
  const range = { limit: fetchLimit, sinceChangeNumber, upToChangeNumber: toChangeNumber };

  switch (section) {
    case 'folders': {
      const after = cursor?.section === 'folders' ? cursor : undefined;
      const rows = changedFoldersSince(db, library, { ...range, after });
      takeSectionRows(rows, state.folders, state, (row) => ({
        changeNumber: row.changeNumber,
        folder: row.folder,
        section: 'folders',
      }));
      break;
    }
    case 'entries': {
      const after = cursor?.section === 'entries' ? cursor : undefined;
      const rows = changedEntriesSince(db, library, { ...range, after });
      takeSectionRows(rows, state.entries, state, (row) => ({
        changeNumber: row.changeNumber,
        entry: row.entry,
        section: 'entries',
      }));
      break;
    }
    case 'entryTags': {
      const after = cursor?.section === 'entryTags' ? cursor : undefined;
      const rows = changedEntryTagsSince(db, library, { ...range, after });
      takeSectionRows(rows, state.entryTags, state, (row) => ({
        changeNumber: row.changeNumber,
        entry: row.entry,
        section: 'entryTags',
        tag: row.tag,
      }));
      break;
    }
    case 'folderRatings': {
      const after = cursor?.section === 'folderRatings' ? cursor : undefined;
      const rows = changedFolderRatingsSince(db, library, { ...range, after });
      takeSectionRows(rows, state.folderRatings, state, (row) => ({
        changeNumber: row.changeNumber,
        path: row.path,
        section: 'folderRatings',
      }));
      break;
    }
    case 'indexedFolders': {
      const after = cursor?.section === 'indexedFolders' ? cursor : undefined;
      const rows = changedIndexedFoldersSince(db, library, { ...range, after });
      takeSectionRows(rows, state.indexedFolders, state, (row) => ({
        changeNumber: row.changeNumber,
        directoryId: row.directoryId,
        section: 'indexedFolders',
      }));
      break;
    }
    case 'removedRows': {
      const after = cursor?.section === 'removedRows' ? cursor : undefined;
      const rows = removedRowsSince(db, library, { ...range, after });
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
  const {
    cursor,
    expectedEpoch,
    limit = CATCH_UP_PAGE_SIZE,
    sinceChangeNumber,
    upToChangeNumber,
  } = options;
  const meta = readMetaOrEmpty(db);

  if (expectedEpoch !== undefined && expectedEpoch !== meta.epoch) {
    return {
      currentChangeNumber: meta.changeNumber,
      epoch: meta.epoch,
      kind: 'requiresSnapshot',
      minRetainedChangeNumber: meta.minRetainedChangeNumber,
      reason: 'epochChanged',
      schemaVersion: meta.schemaVersion,
    };
  }

  if (sinceChangeNumber < meta.minRetainedChangeNumber) {
    return {
      currentChangeNumber: meta.changeNumber,
      epoch: meta.epoch,
      kind: 'requiresSnapshot',
      minRetainedChangeNumber: meta.minRetainedChangeNumber,
      reason: 'tombstonesPruned',
      schemaVersion: meta.schemaVersion,
    };
  }

  const toChangeNumber =
    upToChangeNumber === undefined
      ? meta.changeNumber
      : Math.min(upToChangeNumber, meta.changeNumber);
  const totalEntries = countEntries(db, library);
  const librarySummary = cursor
    ? null
    : changedLibrarySummarySince(db, library, sinceChangeNumber, toChangeNumber);

  const state: PageAccumulator = {
    entries: [],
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
