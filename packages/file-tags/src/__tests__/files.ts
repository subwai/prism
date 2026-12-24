import type { OpenVideo } from '#video-tags';
import type { PositionedFile } from '#windowed-file';
import { execFile as execFileCallback } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { onTestFinished, test } from 'vitest';

const require = createRequire(import.meta.url);

const execFile = promisify(execFileCallback);

/** An in-memory `PositionedFile` backed by a Buffer, avoiding disk fsync latency in unit tests. */
export class MemoryFile implements PositionedFile {
  #bytes: Buffer;
  writes = 0;
  syncs = 0;

  constructor(initial: Buffer) {
    this.#bytes = Buffer.from(initial);
  }

  get bytes(): Buffer {
    return this.#bytes;
  }

  get size(): number {
    return this.#bytes.length;
  }

  read(buffer: Buffer, offset: number, length: number, position: number) {
    const available = Math.max(0, Math.min(length, this.#bytes.length - position));
    this.#bytes.copy(buffer, offset, position, position + available);
    return Promise.resolve({ bytesRead: available });
  }

  write(buffer: Buffer, offset: number, length: number, position: number) {
    this.writes += 1;
    const end = position + length;
    if (end > this.#bytes.length) {
      const grown = Buffer.alloc(end);
      this.#bytes.copy(grown);
      this.#bytes = grown;
    }
    buffer.copy(this.#bytes, position, offset, offset + length);
    return Promise.resolve();
  }

  sync() {
    this.syncs += 1;
    return Promise.resolve();
  }
}

const fixtureBytesCache = new Map<string, Promise<Buffer>>();

/** Loads the bytes of fixture `name` once and returns a fresh in-memory copy for `writeOpenVideoTags`. */
export async function memoryFixture(name: string): Promise<{
  file: MemoryFile;
  openFile: () => OpenVideo;
}> {
  let cached = fixtureBytesCache.get(name);
  if (!cached) {
    cached = readFile(path.join(import.meta.dirname, 'fixtures', name));
    fixtureBytesCache.set(name, cached);
  }
  const file = new MemoryFile(await cached);
  return {
    file,
    openFile: () => ({ file, name, size: file.size }),
  };
}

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

// The ffmpeg that checks a video still plays. `ffmpeg-static` downloads it on install. Its types
// declare an ES default export, but it is a CommonJS module whose export is the path itself.
const ffmpegPath = require('ffmpeg-static') as string | null;
if (ffmpegPath === null) {
  throw new Error('ffmpeg-static has no ffmpeg for this computer.');
}
const FFMPEG = ffmpegPath;

/**
 * How long a playback test may take. Each runs ffmpeg several times, one after another: on CI's
 * runners, shared with the other packages' tasks, one took 5.3 s and failed Vitest's default of
 * 5 s.
 */
const PLAYBACK_TIMEOUT_MS = 30_000;

/** A test that checks with ffmpeg that a video still plays after a write. */
export function playbackTest(name: string, body: () => Promise<void>): void {
  test(name, body, PLAYBACK_TIMEOUT_MS);
}

/**
 * Checks in one ffmpeg run that every frame of `file` decodes without error and returns the
 * copied-packet checksums of every stream, which a tag-only write must keep identical.
 */
export async function verifyPlayback(file: string): Promise<string[]> {
  const { stderr, stdout } = await execFile(FFMPEG, [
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

/**
 * The file's global tags as ffmpeg reads them, which is how players see them. ffmpeg prints them
 * in its metadata format: a `;FFMETADATA1` header, then a `name=value` line for each, before any
 * `[STREAM]` or `[CHAPTER]` section. The format escapes `=`, `;`, `#`, `\` and line breaks with a
 * backslash, and the tags these tests write hold none of them, so nothing is unescaped.
 */
export async function ffmpegTags(file: string): Promise<Record<string, string>> {
  const { stdout } = await execFile(FFMPEG, [
    '-v',
    'error',
    '-nostdin',
    '-i',
    file,
    '-f',
    'ffmetadata',
    '-',
  ]);
  const globalLines = stdout.split('\n').slice(1);
  const sectionStart = globalLines.findIndex((line) => line.startsWith('['));
  const tagLines = sectionStart === -1 ? globalLines : globalLines.slice(0, sectionStart);
  const tags = tagLines
    .filter((line) => line.includes('='))
    .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]);
  return Object.fromEntries(tags);
}

/** The bytes of `file`. */
export function bytesOf(file: string): Promise<Buffer> {
  return readFile(file);
}
