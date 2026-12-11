import { ApplyJournal } from '#disk/safe-write/apply-journal';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

// The desktop app opens each window's library in a worker of its own, and two windows can open
// the same folder. A journal has one writer at a time, so each library has a few numbered journal
// files, and a worker takes the first one no other worker has open. A file left by a worker that
// crashed is taken by the next worker to find it free, which then finishes or undoes what it
// records.

/** How many workers may write into the same library at once: one per window open on it. */
const JOURNALS_PER_LIBRARY = 8;

/** The start of a journal file's name for the library at `root`: a hash of its path. */
function journalNameFor(root: string): string {
  return createHash('sha256').update(root).digest('hex').slice(0, 16);
}

/**
 * Opens the first free journal for the library at `root`, among the files kept for it in
 * `folder`, which is created if need be. Throws if every one is in use.
 */
export function openJournalForLibrary({
  folder,
  root,
}: {
  folder: string;
  root: string;
}): ApplyJournal {
  mkdirSync(folder, { recursive: true });
  const name = journalNameFor(root);
  for (let number = 1; number <= JOURNALS_PER_LIBRARY; number += 1) {
    const opening = ApplyJournal.open(path.join(folder, `${name}-${number}.db`));
    if (opening.kind === 'opened') {
      return opening.journal;
    }
  }
  throw new Error(
    `This folder is open in more than ${JOURNALS_PER_LIBRARY} windows. Close one to change its photos.`,
  );
}
