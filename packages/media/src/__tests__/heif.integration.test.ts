import { convertHeif } from '#heif';
import { readPhotoOnce } from '#read-photo-once';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { expect, onTestFinished, test } from 'vitest';

// An iPhone-style HEIC photo, 96 by 48, compressed with HEVC, which Sharp's build can't decode.
// Made with `sips` on macOS, since Sharp can write HEIF only as AV1.
const HEVC_PHOTO = path.join(import.meta.dirname, 'fixtures', 'hevc.heic');

// `sips` converts on macOS, and libheif's `heif-dec` on Linux, which CI installs as Prism Host's
// Docker image does. Windows' converter has its own tests in `@prism/windows-imaging`.
const hasConverter = process.platform === 'darwin' || process.platform === 'linux';

async function tempDirectory() {
  const dir = await mkdtemp(path.join(tmpdir(), 'heif-'));
  onTestFinished(() => rm(dir, { force: true, recursive: true }));
  return dir;
}

test.runIf(hasConverter)('an HEVC photo converts to a full-size JPEG', async () => {
  const jpeg = await convertHeif(HEVC_PHOTO, new AbortController().signal);
  expect(await sharp(jpeg).metadata()).toMatchObject({ format: 'jpeg', height: 48, width: 96 });
});

test.runIf(hasConverter)("an HEVC photo's thumbnail comes from the conversion", async () => {
  const { thumbnail } = await readPhotoOnce(HEVC_PHOTO, {
    preview: { maxEdge: 400 },
    signal: new AbortController().signal,
  });
  expect(await sharp(thumbnail).metadata()).toMatchObject({
    format: 'webp',
    height: 48,
    width: 96,
  });
});

test.runIf(hasConverter)('a HEIC file the system cannot read fails to convert', async () => {
  const file = path.join(await tempDirectory(), 'photo.heic');
  await writeFile(file, 'not a photo');
  await expect(convertHeif(file, new AbortController().signal)).rejects.toThrow(
    'The system could not read this photo.',
  );
});
