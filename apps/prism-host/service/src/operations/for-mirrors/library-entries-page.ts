import { readNewestPrimaryRecord } from '#auth/primary-records';
import type { HostDatabase } from '#database/open';
import type { HostLibraryRuntime } from '#library/host-library';
import { saveMirrorConfirmation } from '#repositories/mirror-confirmations';
import { findOperationLogHead } from '#repositories/operation-log-head';
import type { EntryWithSidecar } from '@prism/catalog';
import { joinEntryId, parentIdOf } from '@prism/shared';
import {
  type LibraryEntriesRequest,
  type LibraryEntriesResponse,
  type LibraryEntry,
  LibraryPathSchema,
  MAX_LIBRARY_ENTRIES_PER_PAGE,
} from '@prism/sync';
import { is } from 'valibot';

/** Each entry can bring its sidecar along, so a page reads half as many as it may hold. */
const CATALOG_ENTRIES_PER_PAGE = MAX_LIBRARY_ENTRIES_PER_PAGE / 2;

/**
 * A page of what the primary's catalog lists, with photos' sidecars, which it keeps with their
 * photos rather than as entries, for a mirror that compares itself with it. It also says
 * where the log was just before. The first page also counts as the mirror having applied the log
 * up to there, so the entries it needs next aren't trimmed while it reads the rest.
 */
export async function readLibraryEntriesPage(options: {
  db: HostDatabase;
  deviceId: string;
  nowMs: number;
  request: LibraryEntriesRequest;
  runtime: HostLibraryRuntime;
}): Promise<LibraryEntriesResponse> {
  const { db, request, runtime } = options;
  const head = findOperationLogHead(db);
  const epoch = readNewestPrimaryRecord(db)?.epoch;
  const logEnd =
    head && epoch !== undefined
      ? { epoch, hash: head.lastHash, sequence: head.lastSequence }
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
  const rows = runtime.listEntriesAfter(request.after ?? 0, CATALOG_ENTRIES_PER_PAGE);
  const isLast = rows.length < CATALOG_ENTRIES_PER_PAGE;
  return {
    entries: rows.flatMap((row) => libraryEntriesOf(row)),
    logEnd,
    next: isLast ? null : (rows.at(-1)?.entry ?? null),
  };
}

/** The entry of `row` and its photo's sidecar, without names that other systems can't hold. */
function libraryEntriesOf(row: EntryWithSidecar): LibraryEntry[] {
  const { id, kind, modifiedMs, sidecar, size } = row;
  const entries: LibraryEntry[] = [];
  if (kind === 'directory') {
    entries.push({ kind: 'folder', path: id });
  } else if (modifiedMs !== null && size !== null) {
    entries.push({ kind: 'file', modifiedTimeMs: modifiedMs, path: id, sizeBytes: size });
  }
  if (sidecar) {
    entries.push({
      kind: 'file',
      modifiedTimeMs: sidecar.modifiedMs,
      path: joinEntryId(parentIdOf(id), sidecar.name),
      sizeBytes: sidecar.size,
    });
  }
  // The log leaves such names out too.
  return entries.filter((entry) => is(LibraryPathSchema, entry.path));
}
