import { downloadFile } from '#mirror/files/download-file';
import type { Mirror } from '#mirror/mirror';
import { isMirrorFolder } from '#mirror/mirror-folder';
import {
  deleteMissingFiles,
  findNextMissingFile,
  type MissingFilePlace,
} from '#repositories/missing-files';
import { debug } from '@prism/shared';
import type { SyncTransportClient } from '@prism/sync';

const log = debug('host:mirror');

/** How a run of copying ended. */
export type CopyRun =
  /** Every missing file was tried; those that failed are tried again from the start. */
  | { kind: 'finished' }
  /** The time was up; carry on after the file at `place`. */
  | { kind: 'time-up'; place: MissingFilePlace | null }
  | { kind: 'folder-missing' }
  | { kind: 'low-on-space' };

/**
 * Copies missing files from the primary, one at a time, starting after the one at `place` and
 * stopping once `untilMs` has passed. A file that can't be copied now stays on the list and
 * doesn't hold up the rest.
 */
export async function copyMissingFiles(
  mirror: Mirror,
  options: {
    client: SyncTransportClient;
    place: MissingFilePlace | null;
    signal: AbortSignal;
    untilMs: number;
  },
): Promise<CopyRun> {
  const { client, signal, untilMs } = options;
  let { place } = options;
  while (mirror.nowMs() < untilMs) {
    signal.throwIfAborted();
    const file = findNextMissingFile(mirror.db, place);
    if (!file) {
      return { kind: 'finished' };
    }
    // oxlint-disable-next-line no-await-in-loop -- one file at a time, so one is ever half done
    if (!(await isMirrorFolder(mirror.folder, mirror.identity))) {
      return { kind: 'folder-missing' };
    }
    // oxlint-disable-next-line no-await-in-loop
    const result = await downloadFile(mirror, { client, file, signal });
    switch (result) {
      case 'copied': {
        deleteMissingFiles(mirror.db, file.path);
        break;
      }
      case 'changed':
      case 'damaged':
      case 'in-use':
      case 'unreadable': {
        log('couldn’t copy %s: %s', file.path, result);
        break;
      }
      case 'low-on-space': {
        return { kind: 'low-on-space' };
      }
      // No default
    }
    place = file;
  }
  return { kind: 'time-up', place };
}
