import { openJournalForLibrary } from '#disk/safe-write/journal-for-library';
import { tempLibrary } from './temp-library.ts';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

const BEFORE = { fileId: '7', mtimeMs: 1000, size: 10 };

test('two windows on one folder each take a journal of their own', async () => {
  const { root, top } = await tempLibrary();
  const folder = path.join(top, 'apply-journals');
  const first = openJournalForLibrary({ folder, root });
  const second = openJournalForLibrary({ folder, root });
  onTestFinished(() => {
    first.close();
    second.close();
  });
  first.recordInPlace({ before: BEFORE, changes: [], path: 'a.jpg' });
  expect(second.count()).toBe(0);
  const journals = (await readdir(folder)).filter((name) => name.endsWith('.db'));
  expect(journals).toHaveLength(2);
});

test('the next window takes the journal a closed one left, with what it left unfinished', async () => {
  const { root, top } = await tempLibrary();
  const folder = path.join(top, 'apply-journals');
  const crashed = openJournalForLibrary({ folder, root });
  crashed.recordInPlace({ before: BEFORE, changes: [], path: 'a.jpg' });
  crashed.close();
  const next = openJournalForLibrary({ folder, root });
  onTestFinished(() => next.close());
  expect(next.leftOver()).toMatchObject([{ path: 'a.jpg' }]);
});

test('another folder has journals of its own', async () => {
  const { root, top } = await tempLibrary();
  const folder = path.join(top, 'apply-journals');
  const one = openJournalForLibrary({ folder, root });
  const other = openJournalForLibrary({ folder, root: path.join(root, '2019') });
  onTestFinished(() => {
    one.close();
    other.close();
  });
  one.recordInPlace({ before: BEFORE, changes: [], path: 'a.jpg' });
  one.close();
  const again = openJournalForLibrary({ folder, root: path.join(root, '2019') });
  onTestFinished(() => again.close());
  expect(again.leftOver()).toEqual([]);
});
