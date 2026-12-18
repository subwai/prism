import { execFile as execFileCallback, spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, onTestFinished, test } from 'vitest';

const execFile = promisify(execFileCallback);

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

/** Whether ffmpeg and ffprobe are installed, which check that a video still plays. */
const hasFfmpeg = ['ffmpeg', 'ffprobe'].every((tool) => spawnSync(tool, ['-version']).status === 0);

/** Whether this run is on CI, where the playback checks must run. */
const isCI = Boolean(process.env.CI);

/**
 * How long a playback test may take. Each runs ffmpeg several times, one after another: on CI's
 * runners, shared with the other packages' tasks, one took 5.3 s and failed Vitest's default of
 * 5 s.
 */
const PLAYBACK_TIMEOUT_MS = 30_000;

/**
 * A test that checks with ffmpeg that a video still plays after a write. Where ffmpeg isn't
 * installed it is reported as skipped, except on CI, where it fails instead: a check that went
 * missing there would go unnoticed.
 */
export function playbackTest(name: string, body: () => Promise<void>): void {
  test.skipIf(!hasFfmpeg && !isCI)(
    name,
    async () => {
      expect(hasFfmpeg, 'ffmpeg and ffprobe must be installed on CI').toBe(true);
      await body();
    },
    PLAYBACK_TIMEOUT_MS,
  );
}

/**
 * Checks in one ffmpeg run that every frame of `file` decodes without error and returns the
 * copied-packet checksums of every stream, which a tag-only write must keep identical.
 */
export async function verifyPlayback(file: string): Promise<string[]> {
  const { stderr, stdout } = await execFile('ffmpeg', [
    '-v',
    'error',
    '-nostdin',
    '-i',
    file,
    '-map',
    '0',
    '-c',
    'copy',
    '-f',
    'framemd5',
    '-',
    '-f',
    'null',
    '-',
  ]);
  if (stderr.trim() !== '') {
    throw new Error(`ffmpeg reported decode errors for ${file}: ${stderr}`);
  }
  // Lines starting with `#` describe the streams, and name the file.
  const checksums = stdout.split('\n').filter((line) => line !== '' && !line.startsWith('#'));
  // Otherwise two failed reads would compare as equal.
  if (checksums.length === 0) {
    throw new Error(`ffmpeg read no frames from ${file}.`);
  }
  return checksums;
}

/** The file's global tags as ffprobe reads them, which is how players see them. */
export async function ffprobeTags(file: string): Promise<Record<string, string>> {
  const { stdout } = await execFile('ffprobe', [
    '-v',
    'error',
    '-show_entries',
    'format_tags',
    '-of',
    'json',
    file,
  ]);
  return (JSON.parse(stdout) as { format?: { tags?: Record<string, string> } }).format?.tags ?? {};
}

/** The bytes of `file`. */
export function bytesOf(file: string): Promise<Buffer> {
  return readFile(file);
}
