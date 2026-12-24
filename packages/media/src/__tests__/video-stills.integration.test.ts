import { hasThumbnail, thumbnailCache, thumbnailFile } from '#thumbnails/cache';
import { generateThumbnail } from '#thumbnails/generate-thumbnail';
import { thumbnailKey } from '#thumbnails/thumbnail-key';
import { ffmpegStillReader, readVideoStill } from '#video-stills';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { expect, onTestFinished, test } from 'vitest';

const require = createRequire(import.meta.url);
const FFMPEG_TIMEOUT_MS = 30_000;

// `ffmpeg-static` downloads ffmpeg on install, the same build Prism Host's installers bundle. Its
// types declare an ES default export, but it is a CommonJS module whose export is the path itself.
const ffmpegPath = require('ffmpeg-static') as string | null;
if (ffmpegPath === null) {
  throw new Error('ffmpeg-static has no ffmpeg for this computer.');
}
const FFMPEG = { ffmpegPath };

/** Runs a test that makes stills with ffmpeg, which takes longer than Vitest's default 5 s on CI. */
function ffmpegTest(name: string, body: () => Promise<void>): void {
  test(name, body, FFMPEG_TIMEOUT_MS);
}

async function tempDirectory() {
  const dir = await mkdtemp(path.join(tmpdir(), 'video-stills-'));
  onTestFinished(() => rm(dir, { force: true, recursive: true }));
  return dir;
}

ffmpegTest('extracts a PNG opening frame from MP4 and WebM without upscaling', async () => {
  const { signal } = new AbortController();
  const mp4 = require.resolve('@prism/test-media/clip.mp4');
  const webm = require.resolve('@prism/test-media/clip.webm');

  const mp4Still = await readVideoStill(mp4, { height: 384, width: 384 }, signal, FFMPEG);
  expect(await sharp(mp4Still).metadata()).toMatchObject({
    format: 'png',
    height: 180,
    width: 320,
  });

  const webmStill = await readVideoStill(webm, { height: 384, width: 384 }, signal, FFMPEG);
  expect(await sharp(webmStill).metadata()).toMatchObject({
    format: 'png',
    height: 180,
    width: 320,
  });
});

ffmpegTest('scales down larger videos to fit inside the requested size', async () => {
  const { signal } = new AbortController();
  const mp4 = require.resolve('@prism/test-media/clip.mp4');

  const scaled = await readVideoStill(mp4, { height: 160, width: 160 }, signal, FFMPEG);
  expect(await sharp(scaled).metadata()).toMatchObject({
    format: 'png',
    height: 90,
    width: 160,
  });
});

ffmpegTest('plugs into generateThumbnail as a plain-Node StillImageReader', async () => {
  const dir = await tempDirectory();
  const cache = thumbnailCache(path.join(dir, 'cache'));
  const file = require.resolve('@prism/test-media/clip.mp4');
  const source = { file, info: await stat(file) };
  const key = thumbnailKey(source, true);

  await generateThumbnail(cache, {
    key,
    signal: new AbortController().signal,
    source,
    stillImage: ffmpegStillReader(FFMPEG),
  });

  await expect(hasThumbnail(cache, key)).resolves.toBe(true);
  expect(await sharp(thumbnailFile(cache.directory, key)).metadata()).toMatchObject({
    format: 'webp',
    height: 180,
    width: 320,
  });
});

ffmpegTest('enforces maxOutputBytes cap and rejects corrupt video files', async () => {
  const { signal } = new AbortController();
  const mp4 = require.resolve('@prism/test-media/clip.mp4');

  await expect(
    readVideoStill(mp4, { height: 384, width: 384 }, signal, { ...FFMPEG, maxOutputBytes: 64 }),
  ).rejects.toThrow(/exceeded/u);

  const dir = await tempDirectory();
  const broken = path.join(dir, 'broken.mp4');
  await writeFile(broken, 'not a real video file');
  await expect(readVideoStill(broken, { height: 384, width: 384 }, signal, FFMPEG)).rejects.toThrow(
    /ffmpeg failed/u,
  );
});

test('aborts immediately when signal is already aborted and rejects invalid ffmpegPath', async () => {
  const mp4 = require.resolve('@prism/test-media/clip.mp4');
  const controller = new AbortController();
  controller.abort();

  await expect(readVideoStill(mp4, { height: 384, width: 384 }, controller.signal)).rejects.toThrow(
    /abort/iu,
  );

  await expect(
    readVideoStill(mp4, { height: 384, width: 384 }, new AbortController().signal, {
      ffmpegPath: '/nonexistent/prism-ffmpeg-binary',
    }),
  ).rejects.toThrow(/Could not run ffmpeg/u);
});

test('stops an in-flight process promptly when AbortSignal fires', async () => {
  const mp4 = require.resolve('@prism/test-media/clip.mp4');
  const controller = new AbortController();
  const pending = readVideoStill(mp4, { height: 384, width: 384 }, controller.signal, {
    // Use Node itself sleeping indefinitely in place of a stalled ffmpeg process so the test
    // works identically on every platform without needing external tools.
    ffmpegPath: process.execPath,
  });
  // Abort shortly after spawn; Node ignores unknown ffmpeg args or fails/exits once killed.
  controller.abort();
  await expect(pending).rejects.toThrow(/abort/iu);
});
