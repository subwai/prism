// The mass-change pause: a mirror stops pulling before an operation that would take it past
// about 500 files deleted for good, or 500 files rewritten from outside Prism, within a day,
// until an owner confirms in the app. Sync copies mistakes too, and this is what keeps a mass
// delete or ransomware on the primary from reaching every copy. While a mirror is paused it also
// stops pruning the versions it keeps, so the good copies stay.
//
// Moves, Trash, Put Back and adds never count: they lose nothing on a mirror. Neither do Prism's
// own content changes, such as ratings, which only owners' and members' notes make.

import type { OperationEntry, OperationTarget } from '#operations/operation-schema';

/** How many files may be deleted, or rewritten from outside Prism, within the window. */
export const MASS_CHANGE_FILE_LIMIT = 500;

/**
 * How far back the counts reach, by the primary's log times. A day catches ransomware that works
 * slowly through the library, and going by the log's times rather than the pull's means a mirror
 * catching up on a month of ordinary changes at once isn't paused for it.
 */
export const MASS_CHANGE_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Files that count toward the pause. */
export interface MassChangeCounts {
  /** Files deleted for good. A deleted folder counts every file it held. */
  deletedFiles: number;
  /** Files whose content changed outside Prism. */
  rewrittenFiles: number;
}

/** Returns how many files an entry deletes for good, and how many it rewrites from outside. */
export function countMassChangeFiles(
  entry: Pick<OperationEntry, 'change' | 'source'>,
): MassChangeCounts {
  const { change } = entry;
  switch (change.kind) {
    case 'delete': {
      return { deletedFiles: countTargetFiles(change.target), rewrittenFiles: 0 };
    }
    case 'change-file': {
      return { deletedFiles: 0, rewrittenFiles: entry.source === 'outside' ? 1 : 0 };
    }
    case 'add-file':
    case 'add-folder':
    case 'move':
    case 'trash':
    case 'put-back': {
      return { deletedFiles: 0, rewrittenFiles: 0 };
    }
    // No default
  }
}

function countTargetFiles(target: OperationTarget): number {
  switch (target.kind) {
    case 'file': {
      return 1;
    }
    case 'folder': {
      return target.fileCount;
    }
    // No default
  }
}

export type MassChangeCheck =
  | { kind: 'go-ahead' }
  /** Applying the entry would pass the limit: pause until an owner confirms. */
  | { fileCount: number; kind: 'pause'; reason: 'mass-delete' | 'mass-rewrite' };

/**
 * Decides whether a mirror may apply an entry, given what it already applied.
 *
 * `recentCounts` adds up `countMassChangeFiles` over the entries the mirror applied whose log
 * time is within `MASS_CHANGE_WINDOW_MS` before this entry's, and that came after an owner's last
 * go-ahead, so a confirmed run doesn't pause the mirror again.
 */
export function checkMassChange(options: {
  entry: Pick<OperationEntry, 'change' | 'source'>;
  recentCounts: MassChangeCounts;
}): MassChangeCheck {
  const added = countMassChangeFiles(options.entry);
  const deletedFiles = options.recentCounts.deletedFiles + added.deletedFiles;
  const rewrittenFiles = options.recentCounts.rewrittenFiles + added.rewrittenFiles;
  if (added.deletedFiles > 0 && deletedFiles > MASS_CHANGE_FILE_LIMIT) {
    return { fileCount: deletedFiles, kind: 'pause', reason: 'mass-delete' };
  }
  if (added.rewrittenFiles > 0 && rewrittenFiles > MASS_CHANGE_FILE_LIMIT) {
    return { fileCount: rewrittenFiles, kind: 'pause', reason: 'mass-rewrite' };
  }
  return { kind: 'go-ahead' };
}
