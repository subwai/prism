import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { onTestFinished } from 'vitest';

/** A temporary library folder deleted after the test. */
export async function tempLibrary() {
  const top = await mkdtemp(path.join(tmpdir(), 'prism-safe-write-'));
  onTestFinished(() => rm(top, { force: true, recursive: true }));
  const root = path.join(top, 'library');
  await mkdir(path.join(root, '2019'), { recursive: true });
  return { root, top };
}

/** Writes `contents` at the library path `libraryPath` in `root`, and returns its full path. */
export async function fileIn(root: string, libraryPath: string, contents: string | Buffer) {
  const file = path.join(root, ...libraryPath.split('/'));
  await writeFile(file, contents);
  return file;
}
