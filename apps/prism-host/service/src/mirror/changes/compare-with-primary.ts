import { runHostTransaction } from '#database/open';
import {
  type MissingFilesUpdate,
  needFile,
  updateMissingFiles,
} from '#mirror/changes/apply-change';
import {
  countLeftoverFiles,
  removeLeftoverPaths,
  removeLeftovers,
} from '#mirror/changes/leftovers';
import { undoRounding } from '#mirror/files/rounded-times';
import type { Mirror } from '#mirror/mirror';
import { isMirrorFolder } from '#mirror/mirror-folder';
import type { MassChangeKind, MirrorProblem } from '#mirror/mirror-problem';
import {
  findMirrorProgress,
  forgetComparison,
  saveComparison,
} from '#repositories/mirror-progress';
import { deleteAllMissingFiles } from '#repositories/missing-files';
import { isThere } from '@prism/library';
import { fileOfEntry } from '@prism/shared/entry-files';
import {
  type AppliedLogPoint,
  LibraryEntriesResponseSchema,
  type LibraryEntry,
  MASS_CHANGE_FILE_LIMIT,
  OPERATION_API_PATHS,
  type SyncTransportClient,
} from '@prism/sync';
import { mkdir } from 'node:fs/promises';

/**
 * Makes the mirror's copy match all the primary holds, whatever the log missed: deletes what the
 * primary no longer has, then lists the files it lacks or has another version of, to be copied.
 * This is how a new mirror starts, and how any mirror catches up on what isn't in the log.
 *
 * Returns the problem if it would delete or replace more files than an owner has to confirm, or
 * can't count them.
 */
export async function compareWithPrimary(
  mirror: Mirror,
  options: {
    /** The problem an owner approved after the last comparison, or `null` if none. */
    approvedKind: MirrorProblem['kind'] | null;
    client: SyncTransportClient;
    /** Maximum files deleted or replaced before requiring owner confirmation (default 500). */
    massChangeLimit?: number;
    /** Whether someone copied the files here by hand, over a disk that may round their times. */
    mayHaveRoundedTimes: boolean;
    signal: AbortSignal;
  },
): Promise<MirrorProblem | null> {
  const throughSequence = findMirrorProgress(mirror.db).lastApplied?.sequence ?? 0;
  const limit = options.massChangeLimit ?? MASS_CHANGE_FILE_LIMIT;
  // An owner who confirmed one kind hasn't seen how many files the other is about.
  const needsApproval = (kind: MassChangeKind, fileCount: number) =>
    options.approvedKind !== kind && fileCount > limit;
  // Counted first, so that a mass delete is noticed before the first file goes.
  const leftovers = await countLeftoverFiles(mirror, { ...options, maxCollectedPaths: limit });
  if (leftovers.kind === 'unreadable-folder') {
    return leftovers;
  }
  if (needsApproval('mass-delete', leftovers.fileCount)) {
    return { fileCount: leftovers.fileCount, kind: 'mass-delete', throughSequence };
  }
  // Before listing what is missing, which then covers a file deleted under its name's old spelling.
  if (leftovers.paths === null) {
    await removeLeftovers(mirror, options);
  } else if (leftovers.paths.length > 0) {
    await removeLeftoverPaths(mirror, leftovers.paths, options.signal);
  }
  const { logEnd, replacedCount } = await listMissingFiles(mirror, options);
  if (needsApproval('mass-rewrite', replacedCount)) {
    return { fileCount: replacedCount, kind: 'mass-rewrite', throughSequence };
  }
  saveComparison(mirror.db, { comparedAtMs: mirror.nowMs(), logEnd });
  return null;
}

/**
 * Goes through every file and folder the primary's catalog lists, and puts the files to copy on
 * the list of missing files. Returns how many of them replace another version, and where the log
 * was when the first page was read, which is where to follow it from.
 */
async function listMissingFiles(
  mirror: Mirror,
  options: { client: SyncTransportClient; mayHaveRoundedTimes: boolean; signal: AbortSignal },
): Promise<{ logEnd: AppliedLogPoint | null; replacedCount: number }> {
  const firstPage = await requestEntries(options, null);
  const loggedSequence = firstPage.logEnd?.sequence ?? 0;
  runHostTransaction(mirror.db, () => {
    // Until it is done, the list of missing files is only a part, and the log can't be followed.
    // If Prism stops before then, the next check compares from the start.
    forgetComparison(mirror.db);
    // Files the primary no longer has would stay on the list for ever.
    deleteAllMissingFiles(mirror.db);
  });
  let page = firstPage;
  let replacedCount = 0;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- one page at a time keeps memory bounded
    const { replaced, updates } = await findUpdates(mirror, {
      entries: page.entries,
      mayHaveRoundedTimes: options.mayHaveRoundedTimes,
      signal: options.signal,
    });
    replacedCount += replaced;
    runHostTransaction(mirror.db, () => {
      for (const update of updates) {
        updateMissingFiles(mirror.db, update, loggedSequence);
      }
    });
    if (page.next === null) {
      break;
    }
    // oxlint-disable-next-line no-await-in-loop
    page = await requestEntries(options, page.next);
  }
  return { logEnd: firstPage.logEnd, replacedCount };
}

async function requestEntries(
  { client, signal }: { client: SyncTransportClient; signal: AbortSignal },
  after: number | null,
) {
  const { body } = await client.requestJson({
    body: { after },
    method: 'POST',
    path: OPERATION_API_PATHS.entries,
    schema: LibraryEntriesResponseSchema,
    signal,
  });
  return body;
}

/**
 * Makes the folders of a page, and finds which of its files the mirror still needs, and how many
 * of those replace something.
 */
async function findUpdates(
  mirror: Mirror,
  options: {
    entries: readonly LibraryEntry[];
    mayHaveRoundedTimes: boolean;
    signal: AbortSignal;
  },
): Promise<{ replaced: number; updates: MissingFilesUpdate[] }> {
  if (!(await isMirrorFolder(mirror.folder, mirror.identity))) {
    throw new Error('The mirror’s folder isn’t there.');
  }
  const updates: MissingFilesUpdate[] = [];
  let replaced = 0;
  for (const entry of options.entries) {
    options.signal.throwIfAborted();
    switch (entry.kind) {
      case 'file': {
        const { modifiedTimeMs, path, sizeBytes } = entry;
        const file = { modifiedTimeMs, sizeBytes };
        if (options.mayHaveRoundedTimes) {
          // oxlint-disable-next-line no-await-in-loop -- looks at one file at a time
          await undoRounding(fileOfEntry(mirror.folder, path), file);
        }
        // oxlint-disable-next-line no-await-in-loop -- looks at one file at a time
        const update = await needFile(mirror, { file, path });
        updates.push(update);
        // oxlint-disable-next-line no-await-in-loop
        if (update.kind === 'add' && (await isThere(fileOfEntry(mirror.folder, path)))) {
          replaced += 1;
        }
        break;
      }
      case 'folder': {
        // oxlint-disable-next-line no-await-in-loop
        await mkdir(fileOfEntry(mirror.folder, entry.path), { recursive: true });
        break;
      }
      // No default
    }
  }
  return { replaced, updates };
}
