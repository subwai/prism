import { runHostTransaction } from '#database/open';
import { type MissingFilesUpdate, needFile, updateMissingFiles } from '#mirror/apply-change';
import type { Mirror } from '#mirror/mirror';
import { isMirrorFolder } from '#mirror/mirror-folder';
import { forgetComparison, saveComparison } from '#repositories/mirror-progress';
import { deleteAllMissingFiles } from '#repositories/missing-files';
import { fileOfEntry } from '@prism/shared/entry-files';
import {
  LibraryEntriesResponseSchema,
  type LibraryEntry,
  OPERATION_API_PATHS,
  type SyncTransportClient,
} from '@prism/sync';
import { mkdir } from 'node:fs/promises';

/**
 * Goes through every file and folder the primary's catalog lists, and puts those this mirror
 * lacks, or has another version of, on the list of missing files. This is how a new mirror starts,
 * and how one that fell too far behind the log catches up. It then follows the log from where it
 * was when the first page was read.
 *
 * Files the primary no longer has stay on the mirror: only the log deletes.
 */
export async function compareWithPrimary(
  mirror: Mirror,
  options: { client: SyncTransportClient; signal: AbortSignal },
): Promise<void> {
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
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- one page at a time keeps memory bounded
    const updates = await findUpdates(mirror, { entries: page.entries, signal: options.signal });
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
  saveComparison(mirror.db, { comparedAtMs: mirror.nowMs(), logEnd: firstPage.logEnd });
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

/** Makes the folders of a page, and finds which of its files the mirror still needs. */
async function findUpdates(
  mirror: Mirror,
  { entries, signal }: { entries: readonly LibraryEntry[]; signal: AbortSignal },
): Promise<MissingFilesUpdate[]> {
  if (!(await isMirrorFolder(mirror.folder, mirror.identity))) {
    throw new Error('The mirror’s folder isn’t there.');
  }
  const updates: MissingFilesUpdate[] = [];
  for (const entry of entries) {
    signal.throwIfAborted();
    switch (entry.kind) {
      case 'file': {
        const { modifiedTimeMs, path, sizeBytes } = entry;
        const file = { contentHash: null, modifiedTimeMs, sizeBytes };
        // oxlint-disable-next-line no-await-in-loop -- looks at one file at a time
        updates.push(await needFile(mirror, { file, path }));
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
  return updates;
}
