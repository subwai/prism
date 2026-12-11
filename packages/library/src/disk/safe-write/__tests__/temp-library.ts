import { ApplyJournal } from '#disk/safe-write/journal/apply-journal';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { onTestFinished } from 'vitest';

/** A temporary library folder and a folder for its journal, both deleted after the test. */
export async function tempLibrary() {
  const top = await mkdtemp(path.join(tmpdir(), 'prism-safe-write-'));
  onTestFinished(() => rm(top, { force: true, recursive: true }));
  const root = path.join(top, 'library');
  await mkdir(path.join(root, '2019'), { recursive: true });
  const journalFile = path.join(top, 'journal', 'apply-journal.db');
  await mkdir(path.dirname(journalFile));
  return { journalFile, root, top };
}

/** Writes `contents` at the library path `libraryPath` in `root`, and returns its full path. */
export async function fileIn(root: string, libraryPath: string, contents: string | Buffer) {
  const file = path.join(root, ...libraryPath.split('/'));
  await writeFile(file, contents);
  return file;
}

/**
 * Opens the journal at `file`, closing it after the test. In memory by default: a journal on disk
 * waits for the disk at every record, which slows every test running beside it, so only a test
 * that opens a journal again needs a file.
 */
export function openJournal(file = ':memory:'): ApplyJournal {
  const opening = ApplyJournal.open(file);
  if (opening.kind !== 'opened') {
    throw new Error('The test journal is in use.');
  }
  onTestFinished(() => opening.journal.close());
  return opening.journal;
}
