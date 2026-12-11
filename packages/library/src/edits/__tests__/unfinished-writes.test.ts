import { ApplyJournal } from '#disk/safe-write/journal/apply-journal';
import { Share, type ShareState } from '#disk/share/share';
import { recoverUnfinishedWrites } from '#edits/unfinished-writes';
import { folder } from '#library/__tests__/launches';
import { PhotoLibrary } from '#library/library';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

/** A library whose journal holds a change a crashed writer left, and whose share is `state`. */
async function libraryWithUnfinishedWrite(state: ShareState) {
  const root = await folder('unfinished-writes-');
  await writeFile(path.join(root, 'a.jpg'), 'rating=1');
  const journalFile = path.join(await folder('unfinished-writes-journal-'), 'journal.db');
  const crashed = ApplyJournal.open(journalFile);
  if (crashed.kind !== 'opened') {
    throw new Error('in use');
  }
  crashed.journal.recordInPlace({
    before: { fileId: '1', mtimeMs: 0, size: 8 },
    changes: [{ after: Buffer.from('4'), before: Buffer.from('1'), position: 7 }],
    path: 'a.jpg',
  });
  crashed.journal.close();
  const opening = ApplyJournal.open(journalFile);
  if (opening.kind !== 'opened') {
    throw new Error('in use');
  }
  const library = PhotoLibrary.open(root, {
    openApplyJournal: () => Promise.resolve(opening.journal),
    share: new Share(() => Promise.resolve({ state })),
  });
  onTestFinished(async () => {
    await library.close();
    opening.journal.close();
  });
  return { journal: opening.journal, library };
}

test('unfinished writes wait while the share is offline, keeping their records', async () => {
  const { journal, library } = await libraryWithUnfinishedWrite('offline');
  await expect(recoverUnfinishedWrites(library)).resolves.toEqual([]);
  expect(journal.count()).toBe(1);
});

test('unfinished writes are settled once the share is online', async () => {
  const { journal, library } = await libraryWithUnfinishedWrite('online');
  await expect(recoverUnfinishedWrites(library)).resolves.toHaveLength(1);
  expect(journal.count()).toBe(0);
});
