import { openJournal, tempLibrary } from '#disk/safe-write/__tests__/temp-library';
import { ApplyJournal } from '#disk/safe-write/journal/apply-journal';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';

const BEFORE = { fileId: '18446744073709551615', mtimeMs: 1_704_164_645_678.9, size: 4096 };

const CHANGE = { after: Buffer.from('4'), before: Buffer.from('3'), position: 1200 };

test('a change recorded before a writer stopped is left over for the next writer', async () => {
  const { journalFile } = await tempLibrary();
  const first = openJournal(journalFile);
  const inPlace = first.recordInPlace({
    before: BEFORE,
    changes: [CHANGE],
    path: '2019/IMG_1.jpg',
  });
  const swap = first.recordSwap({
    asidePath: '.prism-aside/a',
    before: BEFORE,
    newPath: '2019/.prism-new-b',
    path: '2019/IMG_2.heic',
  });
  first.recordNewFileId(swap, '42');
  // The writer stops without finishing either.
  first.close();

  const next = openJournal(journalFile);
  expect(next.leftOver()).toEqual([
    { before: BEFORE, changes: [CHANGE], id: inPlace, kind: 'in-place', path: '2019/IMG_1.jpg' },
    {
      asidePath: '.prism-aside/a',
      before: BEFORE,
      id: swap,
      kind: 'swap',
      newFileId: '42',
      newPath: '2019/.prism-new-b',
      path: '2019/IMG_2.heic',
    },
  ]);
});

test('changes this writer records are not left over, and a removed one is gone', async () => {
  const { journalFile } = await tempLibrary();
  const journal = openJournal(journalFile);
  const id = journal.recordInPlace({ before: BEFORE, changes: [CHANGE], path: 'IMG_1.jpg' });
  expect(journal.leftOver()).toEqual([]);
  expect(journal.count()).toBe(1);
  journal.remove(id);
  expect(journal.count()).toBe(0);
});

test('a journal another writer has open is in use until it closes', async () => {
  const { journalFile } = await tempLibrary();
  const first = openJournal(journalFile);
  expect(ApplyJournal.open(journalFile)).toEqual({ kind: 'in-use' });
  first.close();
  const second = ApplyJournal.open(journalFile);
  expect(second.kind).toBe('opened');
  if (second.kind === 'opened') {
    second.journal.close();
  }
});

test('a journal from a newer Prism is refused rather than misread', async () => {
  const { journalFile } = await tempLibrary();
  const database = new DatabaseSync(journalFile);
  database.exec('PRAGMA user_version = 2');
  database.close();
  expect(() => ApplyJournal.open(journalFile)).toThrow('newer Prism');
});

test('the journal holds only the changes under way, however many were written', async () => {
  const { journalFile } = await tempLibrary();
  const journal = openJournal(journalFile);
  for (let index = 0; index < 50; index += 1) {
    const id = journal.recordInPlace({
      before: BEFORE,
      changes: [CHANGE],
      path: `IMG_${index}.jpg`,
    });
    journal.remove(id);
  }
  journal.recordInPlace({ before: BEFORE, changes: [CHANGE], path: 'IMG_under_way.jpg' });
  expect(journal.count()).toBe(1);
});
