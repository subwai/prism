import type { StillImageReader } from '#thumbnails/generate-thumbnail';
import { spawn } from 'node:child_process';

/** Default cap on encoded still bytes read from ffmpeg stdout (16 MiB). */
const DEFAULT_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

/** Cap on stderr collected for error diagnostics so noisy broken files cannot grow memory. */
const MAX_STDERR_BYTES = 16 * 1024;

/** Default time limit for extracting a single opening frame from a video. */
const DEFAULT_TIMEOUT_MS = 30_000;

/** Options for extracting a video still image with ffmpeg. */
export interface VideoStillOptions {
  /** Path to the `ffmpeg` binary; defaults to `'ffmpeg'` resolved via `PATH`. */
  ffmpegPath?: string;
  /** Maximum bytes accepted from ffmpeg's image output before aborting. Defaults to 16 MiB. */
  maxOutputBytes?: number;
  /** Maximum time in milliseconds to wait for ffmpeg to produce a frame. Defaults to 30 s. */
  timeoutMs?: number;
}

/** Ensures a target edge is a positive integer before building an ffmpeg filter expression. */
function positiveEdge(value: number, label: string): number {
  const rounded = Math.floor(value);
  if (!Number.isFinite(value) || rounded < 1) {
    throw new RangeError(`Video still ${label} must be a positive number.`);
  }
  return rounded;
}

/**
 * Extracts one opening video frame from `source` using `ffmpeg`, scaled to fit within `size`
 * without enlarging smaller videos, and returns its PNG bytes.
 *
 * Uses `-frames:v 1` with audio, subtitle, and data streams disabled so ffmpeg decodes only the
 * opening keyframe and never reads the rest of a multi-gigabyte video. Aborting `signal` kills the
 * ffmpeg process at once so scrolled-past thumbnails stop doing work.
 */
export function readVideoStill(
  source: string,
  size: { width: number; height: number },
  signal: AbortSignal,
  options: VideoStillOptions = {},
): Promise<Uint8Array> {
  if (signal.aborted) {
    return Promise.reject(
      signal.reason instanceof Error
        ? signal.reason
        : new DOMException('The operation was aborted.', 'AbortError'),
    );
  }
  const width = positiveEdge(size.width, 'width');
  const height = positiveEdge(size.height, 'height');
  const ffmpegPath = options.ffmpegPath ?? 'ffmpeg';
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes <= 0) {
    return Promise.reject(new RangeError('maxOutputBytes must be a positive integer.'));
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return Promise.reject(new RangeError('timeoutMs must be a positive number.'));
  }

  const filter = `scale=w=min(iw\\,${width}):h=min(ih\\,${height}):force_original_aspect_ratio=decrease`;
  const args = [
    '-nostdin',
    '-hide_banner',
    '-loglevel',
    'error',
    '-an',
    '-sn',
    '-dn',
    '-i',
    source,
    '-frames:v',
    '1',
    '-vf',
    filter,
    '-f',
    'image2pipe',
    '-vcodec',
    'png',
    'pipe:1',
  ];

  return new Promise<Uint8Array>((resolve, reject) => {
    const child = spawn(ffmpegPath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const stdoutChunks: Buffer[] = [];
    let stdoutBytes = 0;
    const stderrChunks: Buffer[] = [];
    let stderrBytes = 0;
    let settled = false;
    const timer = setTimeout(() => {
      fail(new Error(`ffmpeg timed out after ${timeoutMs} ms reading ${source}.`));
    }, timeoutMs);

    function cleanup() {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }

    function fail(error: unknown) {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      child.kill('SIGKILL');
      reject(error);
    }

    function onAbort() {
      const reason =
        signal.reason instanceof Error
          ? signal.reason
          : new DOMException('The operation was aborted.', 'AbortError');
      fail(reason);
    }

    signal.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (chunk: Buffer) => {
      if (settled) {
        return;
      }
      stdoutBytes += chunk.byteLength;
      if (stdoutBytes > maxOutputBytes) {
        fail(
          new Error(`ffmpeg still image for ${source} exceeded the ${maxOutputBytes}-byte limit.`),
        );
        return;
      }
      stdoutChunks.push(chunk);
    });

    child.stderr.on('data', (chunk: Buffer) => {
      if (settled || stderrBytes >= MAX_STDERR_BYTES) {
        return;
      }
      const remaining = MAX_STDERR_BYTES - stderrBytes;
      const slice = chunk.byteLength <= remaining ? chunk : chunk.subarray(0, remaining);
      stderrChunks.push(slice);
      stderrBytes += slice.byteLength;
    });

    child.on('error', (error) => {
      fail(new Error(`Could not run ffmpeg (${ffmpegPath}): ${error.message}`, { cause: error }));
    });

    child.on('close', (code, exitSignal) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      const stderrText = Buffer.concat(stderrChunks, stderrBytes).toString('utf8').trim();
      if (code !== 0) {
        const detail = stderrText ? `: ${stderrText}` : '';
        const status = code === null ? `signal ${String(exitSignal)}` : `exit code ${code}`;
        reject(new Error(`ffmpeg failed (${status}) reading ${source}${detail}`));
        return;
      }
      if (stdoutBytes === 0) {
        reject(new Error(`ffmpeg produced no video frame for ${source}.`));
        return;
      }
      const combined = Buffer.concat(stdoutChunks, stdoutBytes);
      resolve(new Uint8Array(combined.buffer, combined.byteOffset, combined.byteLength));
    });
  });
}

/**
 * Plain-Node `StillImageReader` backed by `ffmpeg`, for Prism Host where Electron's native
 * video thumbnailer is unavailable.
 */
export function ffmpegStillReader(options: VideoStillOptions = {}): StillImageReader {
  return (source, size, signal) => readVideoStill(source, size, signal, options);
}
