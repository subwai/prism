import {
  deleteSqliteFiles,
  deleteSqliteSidecars,
  openSqlite,
  openSqliteToWrite,
  WRITER_SETTINGS,
} from '#sqlite/open-sqlite';
import { copyFileSync, existsSync, readdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { expect, onTestFinished, test } from 'vitest';

async function scratchFile() {
  const folder = await mkdtemp(path.join(tmpdir(), 'open-sqlite-'));
  onTestFinished(() => rm(folder, { force: true, recursive: true }));
  return path.join(folder, 'test.db');
}

test('opens the file set up, in write-ahead-log mode with the writer settings', async () => {
  const database = openSqlite(await scratchFile(), {
    busyTimeoutMs: 100,
    setUp: (connection) => connection.exec(WRITER_SETTINGS),
  });
  onTestFinished(() => database.close());
  expect(database.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
});

test('closes the connection again if setting it up fails', () => {
  let opened: DatabaseSync | undefined;
  expect(() =>
    openSqlite(':memory:', {
      busyTimeoutMs: 100,
      setUp: (connection) => {
        opened = connection;
        throw new Error('set-up failed');
      },
    }),
  ).toThrow('set-up failed');
  expect(opened?.isOpen).toBe(false);
});

test('opens a database to write to in a folder it makes, and deletes all its files', async () => {
  const file = path.join(path.dirname(await scratchFile()), 'new-folder', 'test.db');
  const database = openSqliteToWrite(file, {
    migrate: (connection) => connection.exec('CREATE TABLE notes (note TEXT)'),
  });
  onTestFinished(() => database.close());
  expect(database.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
  // Copied while open, as closing the database removes the files beside it.
  const copy = path.join(path.dirname(file), 'copy.db');
  for (const suffix of ['', '-wal', '-shm']) {
    copyFileSync(`${file}${suffix}`, `${copy}${suffix}`);
  }

  deleteSqliteSidecars(copy);
  expect(readdirSync(path.dirname(file)).filter((name) => name.startsWith('copy'))).toEqual([
    'copy.db',
  ]);

  deleteSqliteFiles(copy);
  expect(existsSync(copy)).toBe(false);
});
