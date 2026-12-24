import type { StillImageReader } from '#thumbnails/generate-thumbnail';
import { HEIF_CODECS_MISSING_MESSAGE } from '@prism/shared';
import { isNotFound } from '@prism/shared/fs-errors';
import { convertToJpeg } from '@prism/windows-imaging';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

// A codec is the part of the system that decodes an image format.

const execFileAsync = promisify(execFile);
const QUALITY = 90;
const TIMEOUT_MS = 60_000;
// What Windows' imaging component reports when no codec reads the file, and what Media
// Foundation reports when the HEVC decoder the HEIF one relies on is missing.
const CODEC_MISSING_CODES = ['88982F50', 'C00D5212'];
const UNSUPPORTED = 'HEIC photos can be shown on macOS, Windows and Linux only.';

/**
 * A program that writes a JPEG of a HEIF photo to a file. Neither prints the picture, so the
 * JPEG goes through a file of its own, read and removed again.
 */
interface ConversionProgram {
  /** The program's name, found on the path. */
  name: string;
  /** Its arguments for writing `source` as a JPEG to `target`. */
  argumentsFor: (source: string, target: string) => string[];
}

/** macOS's image tool. It keeps the photo's orientation in the JPEG for the window to apply. */
const SIPS: ConversionProgram = {
  argumentsFor: (source, target) => [
    '-s',
    'format',
    'jpeg',
    '-s',
    'formatOptions',
    String(QUALITY),
    source,
    '--out',
    target,
  ],
  name: 'sips',
};

/**
 * libheif's decoder, which Linux has in place of `sips`; Prism Host's Docker image installs it
 * with the plugin that decodes HEVC. It turns the picture upright itself, and marks the JPEG so.
 */
const HEIF_DEC: ConversionProgram = {
  argumentsFor: (source, target) => ['--quiet', '--quality', String(QUALITY), source, target],
  name: 'heif-dec',
};

/**
 * The error to show when converting fails. On Windows, a missing codec gets its own message,
 * so it isn't mistaken for a broken photo.
 */
function conversionError(error: unknown, detail: string): Error {
  if (CODEC_MISSING_CODES.some((code) => detail.startsWith(code))) {
    return new Error(HEIF_CODECS_MISSING_MESSAGE);
  }
  return new Error(`The system could not read this photo. ${detail}`.trim(), { cause: error });
}

/**
 * The error to show when `program` fails. A program that isn't installed gets its own message,
 * so it isn't mistaken for a broken photo.
 */
function programError(program: ConversionProgram, error: unknown): Error {
  if (isNotFound(error)) {
    return new Error(`HEIC photos need ${program.name}, which isn't installed.`, { cause: error });
  }
  return conversionError(error, String((error as { stderr?: unknown }).stderr ?? ''));
}

/**
 * Reads the JPEG `program` wrote to `target`. A file holding several pictures, such as a burst,
 * `heif-dec` writes as one JPEG each, numbered from 1, and the first stands for the photo.
 */
async function readWrittenJpeg(target: string): Promise<Uint8Array> {
  try {
    return new Uint8Array(await readFile(target));
  } catch {
    const { dir, name } = path.parse(target);
    return new Uint8Array(await readFile(path.join(dir, `${name}-1.jpg`)));
  }
}

/** A JPEG of `source` from `program`, written into a folder of its own and read back. */
async function convertWithProgram(
  program: ConversionProgram,
  source: string,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const folder = await mkdtemp(path.join(tmpdir(), 'prism-heif-'));
  const target = path.join(folder, 'photo.jpg');
  try {
    await execFileAsync(program.name, program.argumentsFor(source, target), {
      signal,
      timeout: TIMEOUT_MS,
    }).catch((error: unknown) => {
      signal.throwIfAborted();
      throw programError(program, error);
    });
    // A program that ran but wrote nothing couldn't read the photo either.
    return await readWrittenJpeg(target).catch((error: unknown) => {
      throw conversionError(error, '');
    });
  } finally {
    await rm(folder, { force: true, recursive: true });
  }
}

/** A JPEG of `source` from Windows' imaging component, which the addon calls in this process. */
async function convertWithWindows(source: string, signal: AbortSignal): Promise<Uint8Array> {
  try {
    return await convertToJpeg(source, QUALITY / 100, signal);
  } catch (error) {
    signal.throwIfAborted();
    throw conversionError(error, error instanceof Error ? error.message : String(error));
  }
}

/**
 * A full-size JPEG of the HEIF photo `source`, for the viewer. Quick Look and the Windows shell
 * only render small still images, so this takes the system's decoder itself: `sips` on macOS,
 * the imaging component on Windows, and libheif's `heif-dec` on Linux. Each shows the picture
 * upright.
 */
export function convertHeif(source: string, signal: AbortSignal): Promise<Uint8Array> {
  switch (process.platform) {
    case 'darwin': {
      return convertWithProgram(SIPS, source, signal);
    }
    case 'win32': {
      return convertWithWindows(source, signal);
    }
    case 'linux': {
      return convertWithProgram(HEIF_DEC, source, signal);
    }
    default: {
      return Promise.reject(new Error(UNSUPPORTED));
    }
  }
}

/**
 * The still image a HEIF photo's thumbnail is made from: the full-size JPEG the viewer shows, which
 * the thumbnail pipeline shrinks itself. Quick Look's still images sit about half a pixel lower
 * than the picture does, which shows as a jump once the viewer swaps its thumbnail for the
 * original, and a still from the very picture the viewer shows cannot. Converting is quick enough
 * for a grid: `sips` decodes faster than it scales, and separate processes run side by side.
 */
export const heifThumbnail: StillImageReader = (source, _size, signal) =>
  convertHeif(source, signal);
