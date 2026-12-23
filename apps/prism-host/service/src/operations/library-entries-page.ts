import { findLogWriter } from '#auth/primary-records';
import type { HostDatabase } from '#database/open';
import type { HostLibraryRuntime } from '#library/host-library';
import { saveMirrorConfirmation } from '#repositories/mirror-confirmations';
import { findOperationLogHead } from '#repositories/operation-log-head';
import {
  type LibraryEntriesRequest,
  type LibraryEntriesResponse,
  type LibraryEntry,
  LibraryPathSchema,
  MAX_LIBRARY_ENTRIES_PER_PAGE,
} from '@prism/sync';
import { is } from 'valibot';

type CatalogEntry = ReturnType<HostLibraryRuntime['listEntriesAfter']>[number];

/**
 * A page of what the primary's catalog lists, for a mirror that compares itself with it, and
 * where the log was just before. The first page also counts as the mirror having applied the log
 * up to there, so the entries it needs next aren't trimmed while it reads the rest.
 */
export async function readLibraryEntriesPage(options: {
  db: HostDatabase;
  deviceId: string;
  hostKey: string;
  nowMs: number;
  request: LibraryEntriesRequest;
  runtime: HostLibraryRuntime;
}): Promise<LibraryEntriesResponse> {
  const { db, request, runtime } = options;
  const head = findOperationLogHead(db);
  const writer = findLogWriter(db, options.hostKey);
  const logEnd =
    head && writer
      ? { epoch: writer.epoch, hash: head.lastHash, sequence: head.lastSequence }
      : null;
  if (request.after === null) {
    saveMirrorConfirmation(db, {
      confirmedAtMs: options.nowMs,
      confirmedSequence: logEnd?.sequence ?? 0,
      deviceId: options.deviceId,
    });
  }
  // A logged change may still be on its way into the catalog.
  await runtime.library.catalog.committed();
  const rows = runtime.listEntriesAfter(request.after ?? 0, MAX_LIBRARY_ENTRIES_PER_PAGE);
  const isLast = rows.length < MAX_LIBRARY_ENTRIES_PER_PAGE;
  return {
    entries: rows.map((row) => libraryEntryOf(row)).filter((entry) => entry !== null),
    logEnd,
    next: isLast ? null : (rows.at(-1)?.entry ?? null),
  };
}

/** `null` for a name that other systems can't hold, which the log leaves out too. */
function libraryEntryOf(row: CatalogEntry): LibraryEntry | null {
  if (!is(LibraryPathSchema, row.id)) {
    return null;
  }
  if (row.kind === 0) {
    return { kind: 'folder', path: row.id };
  }
  return row.modifiedMs === null || row.size === null
    ? null
    : { kind: 'file', modifiedTimeMs: row.modifiedMs, path: row.id, sizeBytes: row.size };
}
