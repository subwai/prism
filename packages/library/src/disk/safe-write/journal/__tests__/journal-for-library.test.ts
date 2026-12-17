import { LIBRARY_ID_FILE, writeLibraryIdFile } from '#disk/library-identity';
import { tempLibrary } from '#disk/safe-write/__tests__/temp-library';
import {
  openExistingJournalForLibrary,
  openJournalForLibrary,
} from '#disk/safe-write/journal/journal-for-library';
import { existsSync } from 'node:fs';
import { readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

const BEFORE = { fileId: '7', mtimeMs: 1000, size: 10 };

test('two windows on one folder each take a journal of their own', async () => {
  const { root, top } = await tempLibrary();
  const folder = path.join(top, 'apply-journals');
  const first = await openJournalForLibrary({ folder, root });
  const second = await openJournalForLibrary({ folder, root });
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
  const crashed = await openJournalForLibrary({ folder, root });
  crashed.recordInPlace({ before: BEFORE, changes: [], path: 'a.jpg' });
  crashed.close();
  const next = await openJournalForLibrary({ folder, root });
  onTestFinished(() => next.close());
  expect(next.leftOver()).toMatchObject([{ path: 'a.jpg' }]);
});

test('another folder has journals of its own', async () => {
  const { root, top } = await tempLibrary();
  const folder = path.join(top, 'apply-journals');
  const one = await openJournalForLibrary({ folder, root });
  const other = await openJournalForLibrary({ folder, root: path.join(root, '2019') });
  onTestFinished(() => {
    one.close();
    other.close();
  });
  one.recordInPlace({ before: BEFORE, changes: [], path: 'a.jpg' });
  one.close();
  const again = await openJournalForLibrary({ folder, root: path.join(root, '2019') });
  onTestFinished(() => again.close());
  expect(again.leftOver()).toEqual([]);
});

test('a library with an ID file keeps its journal when its share is mounted at another path', async () => {
  const { root, top } = await tempLibrary();
  const folder = path.join(top, 'apply-journals');
  await writeLibraryIdFile(root, {
    createdAt: '2026-12-11T10:00:00.000Z',
    everPrimary: true,
    libraryId: 'library-1',
    noBackup: false,
    version: 1,
  });
  const crashed = await openJournalForLibrary({ folder, root });
  crashed.recordInPlace({ before: BEFORE, changes: [], path: 'a.jpg' });
  crashed.close();
  // As macOS names a share's mount when an old one lingers.
  const remounted = `${root}-1`;
  await rename(root, remounted);
  const next = await openJournalForLibrary({ folder, root: remounted });
  onTestFinished(() => next.close());
  expect(next.leftOver()).toMatchObject([{ path: 'a.jpg' }]);
});

test('an ID file this build can’t read doesn’t stop a rating: the path names the journal', async () => {
  const { root, top } = await tempLibrary();
  const folder = path.join(top, 'apply-journals');
  const byPath = await openJournalForLibrary({ folder, root });
  byPath.recordInPlace({ before: BEFORE, changes: [], path: 'a.jpg' });
  byPath.close();
  await writeFile(path.join(root, LIBRARY_ID_FILE), '{ "version": 99 }');
  const next = await openJournalForLibrary({ folder, root });
  onTestFinished(() => next.close());
  expect(next.leftOver()).toMatchObject([{ path: 'a.jpg' }]);
});

test('looking for an existing journal creates no folder or database when none exists yet', async () => {
  const { root, top } = await tempLibrary();
  const folder = path.join(top, 'apply-journals');
  await expect(openExistingJournalForLibrary({ folder, root })).resolves.toBeNull();
  expect(existsSync(folder)).toBe(false);
});

test('looking for an existing journal finds a crashed writer’s journal without creating a second', async () => {
  const { root, top } = await tempLibrary();
  const folder = path.join(top, 'apply-journals');
  const crashed = await openJournalForLibrary({ folder, root });
  crashed.recordInPlace({ before: BEFORE, changes: [], path: 'a.jpg' });
  crashed.close();
  const found = await openExistingJournalForLibrary({ folder, root });
  onTestFinished(() => found?.close());
  expect(found?.leftOver()).toMatchObject([{ path: 'a.jpg' }]);
  const second = await openExistingJournalForLibrary({ folder, root });
  expect(second).toBeNull();
  const journals = (await readdir(folder)).filter((name) => name.endsWith('.db'));
  expect(journals).toHaveLength(1);
});
