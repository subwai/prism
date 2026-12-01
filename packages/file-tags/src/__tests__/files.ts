import { spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { onTestFinished } from 'vitest';

/** Frames that stand in for a video's: what no write may change. */
export const FRAMES = Buffer.from(Array.from({ length: 4096 }, (_unused, index) => index % 251));

/** A new folder for one test, removed after it. */
async function testFolder(): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), 'file-tags-'));
  onTestFinished(() => rm(folder, { force: true, recursive: true }));
  return folder;
}

/** A copy of the fixture `name`, from this folder's `fixtures`, in a new test folder. */
export async function copyOfFixture(name: string): Promise<string> {
  const file = path.join(await testFolder(), name);
  await copyFile(path.join(import.meta.dirname, 'fixtures', name), file);
  return file;
}

/** A file named `name` holding `bytes`, in a new test folder. */
export async function fileOf(name: string, bytes: Buffer): Promise<string> {
  const file = path.join(await testFolder(), name);
  await writeFile(file, bytes);
  return file;
}

/** How many bytes of `before` differ in `after`, which may be longer. */
export function changedBytes(before: Buffer, after: Buffer): number {
  let changed = 0;
  for (let index = 0; index < before.length; index += 1) {
    if (before[index] !== after[index]) {
      changed += 1;
    }
  }
  return changed;
}

/** Whether ffmpeg is installed, to check that a video still plays after a write. */
export const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

/**
 * Whether ffmpeg decodes every frame of `file` without an error, as a player would play it.
 * Only run where ffmpeg is installed: see `hasFfmpeg`.
 */
export function decodesCleanly(file: string): boolean {
  const run = spawnSync('ffmpeg', ['-v', 'error', '-nostdin', '-i', file, '-f', 'null', '-']);
  return run.status === 0 && run.stderr.toString().trim() === '';
}

/** The bytes of `file`. */
export function bytesOf(file: string): Promise<Buffer> {
  return readFile(file);
}
