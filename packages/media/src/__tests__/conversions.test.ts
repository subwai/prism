import { conversions, convertedPhoto } from '#conversions';
import { DECODING } from '#thumbnails/generate-thumbnail';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';

vi.mock(import('node:fs/promises'), async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, readFile: vi.fn(real.readFile) as unknown as typeof real.readFile };
});

vi.mock(import('sharp'), async (importOriginal) => {
  const real = await importOriginal();
  const spy = Object.assign(vi.fn(real.default), real.default);
  return { ...real, default: spy };
});

let fixtureDir = '';
let rotatedOpaqueFile = '';
let opaqueAlphaFile = '';
let transparentFile = '';

async function sourceOf(file: string) {
  return { file, info: await stat(file) };
}

beforeAll(async () => {
  fixtureDir = await mkdtemp(path.join(tmpdir(), 'tiff-conversions-'));
  rotatedOpaqueFile = path.join(fixtureDir, 'rotated.tif');
  opaqueAlphaFile = path.join(fixtureDir, 'opaque-alpha.tif');
  transparentFile = path.join(fixtureDir, 'transparent.tiff');

  await Promise.all([
    sharp({
      create: { background: '#4678ab', channels: 3, height: 16, width: 32 },
    })
      .withMetadata({ orientation: 6 })
      .tiff()
      .toFile(rotatedOpaqueFile),
    sharp({
      create: { background: 'rgba(70, 120, 171, 1)', channels: 4, height: 8, width: 16 },
    })
      .tiff({ compression: 'lzw' })
      .toFile(opaqueAlphaFile),
    sharp({
      create: { background: 'rgba(70, 120, 171, 0.5)', channels: 4, height: 8, width: 16 },
    })
      .tiff({ compression: 'lzw' })
      .toFile(transparentFile),
  ]);
});

afterAll(async () => {
  await rm(fixtureDir, { force: true, recursive: true });
});

beforeEach(() => {
  vi.mocked(readFile).mockClear();
  vi.mocked(sharp).mockClear();
});

test('converts an opaque TIFF into an upright Display P3 JPEG, reading the file once into memory', async () => {
  const controller = new AbortController();
  const store = conversions((_key, work) => work(controller.signal));
  const source = await sourceOf(rotatedOpaqueFile);

  const converted = await convertedPhoto(store, source);

  expect(converted.type).toBe('image/jpeg');
  expect(vi.mocked(readFile)).toHaveBeenCalledTimes(1);
  expect(vi.mocked(readFile)).toHaveBeenCalledWith(rotatedOpaqueFile, {
    signal: controller.signal,
  });

  const readBytes = await vi.mocked(readFile).mock.results[0]?.value;
  expect(readBytes).toBeInstanceOf(Uint8Array);
  expect(vi.mocked(sharp).mock.calls).toEqual([
    [readBytes, DECODING],
    [readBytes, DECODING],
  ]);

  const metadata = await sharp(converted.data).metadata();
  const p3 = await sharp(readBytes as Uint8Array)
    .autoOrient()
    .withIccProfile('p3')
    .jpeg()
    .toBuffer();
  expect(metadata).toMatchObject({ format: 'jpeg', height: 32, width: 16 });
  expect(metadata.icc).toEqual((await sharp(p3).metadata()).icc);
});

test('converts an opaque 4-channel TIFF into a JPEG with a single file read', async () => {
  const controller = new AbortController();
  const store = conversions((_key, work) => work(controller.signal));
  const source = await sourceOf(opaqueAlphaFile);

  const converted = await convertedPhoto(store, source);

  expect(converted.type).toBe('image/jpeg');
  expect(vi.mocked(readFile)).toHaveBeenCalledTimes(1);
  expect(vi.mocked(readFile)).toHaveBeenCalledWith(opaqueAlphaFile, {
    signal: controller.signal,
  });

  const readBytes = await vi.mocked(readFile).mock.results[0]?.value;
  expect(vi.mocked(sharp).mock.calls).toEqual([
    [readBytes, DECODING],
    [readBytes, DECODING],
  ]);
  expect(await sharp(converted.data).metadata()).toMatchObject({
    format: 'jpeg',
    height: 8,
    width: 16,
  });
});

test('converts a transparent TIFF into a PNG keeping its alpha, reading the file once into memory', async () => {
  const controller = new AbortController();
  const store = conversions((_key, work) => work(controller.signal));
  const source = await sourceOf(transparentFile);

  const converted = await convertedPhoto(store, source);

  expect(converted.type).toBe('image/png');
  expect(vi.mocked(readFile)).toHaveBeenCalledTimes(1);
  expect(vi.mocked(readFile)).toHaveBeenCalledWith(transparentFile, {
    signal: controller.signal,
  });

  const readBytes = await vi.mocked(readFile).mock.results[0]?.value;
  expect(readBytes).toBeInstanceOf(Uint8Array);
  expect(vi.mocked(sharp).mock.calls).toEqual([
    [readBytes, DECODING],
    [readBytes, DECODING],
  ]);
  expect(await sharp(converted.data).metadata()).toMatchObject({
    format: 'png',
    hasAlpha: true,
    height: 8,
    width: 16,
  });
});

test('aborts before reading when AbortSignal is already aborted', async () => {
  const controller = new AbortController();
  controller.abort(new Error('scrolled away'));
  const store = conversions((_key, work) => work(controller.signal));
  const source = await sourceOf(rotatedOpaqueFile);

  await expect(convertedPhoto(store, source)).rejects.toThrow('scrolled away');
  expect(vi.mocked(readFile)).not.toHaveBeenCalled();
  expect(vi.mocked(sharp)).not.toHaveBeenCalled();
});

test('aborts during reading and skips Sharp when AbortSignal fires mid-read', async () => {
  const controller = new AbortController();
  const store = conversions((_key, work) => work(controller.signal));
  const source = await sourceOf(rotatedOpaqueFile);

  vi.mocked(readFile).mockImplementationOnce((_path, options) => {
    const signal = (options as { signal?: AbortSignal } | undefined)?.signal;
    return new Promise((_resolve, reject) => {
      signal?.addEventListener(
        'abort',
        () => {
          reject(signal.reason);
        },
        { once: true },
      );
      controller.abort(new Error('cancelled during read'));
    });
  });

  await expect(convertedPhoto(store, source)).rejects.toThrow('cancelled during read');
  expect(vi.mocked(readFile)).toHaveBeenCalledTimes(1);
  expect(vi.mocked(sharp)).not.toHaveBeenCalled();
});

test('aborts before encoding when AbortSignal fires after reading', async () => {
  const controller = new AbortController();
  const store = conversions((_key, work) => work(controller.signal));
  const source = await sourceOf(rotatedOpaqueFile);

  const realReadFile = vi.mocked(readFile).getMockImplementation();
  if (!realReadFile) {
    throw new Error('Expected real readFile implementation');
  }
  vi.mocked(readFile).mockImplementationOnce(async (...args) => {
    const result = await realReadFile(...args);
    controller.abort(new Error('cancelled after read'));
    return result;
  });

  await expect(convertedPhoto(store, source)).rejects.toThrow('cancelled after read');
  expect(vi.mocked(readFile)).toHaveBeenCalledTimes(1);
  expect(vi.mocked(sharp)).not.toHaveBeenCalled();
});

test('caches converted TIFFs and rejects missing or unsupported files', async () => {
  const store = conversions((_key, work) => work(new AbortController().signal));
  const source = await sourceOf(rotatedOpaqueFile);

  const first = await convertedPhoto(store, source);
  const second = await convertedPhoto(store, source);
  expect(second).toBe(first);
  expect(vi.mocked(readFile)).toHaveBeenCalledTimes(1);

  await expect(
    convertedPhoto(store, {
      file: path.join(fixtureDir, 'photo.jpg'),
      info: source.info,
    }),
  ).rejects.toThrow(/Only HEIF and TIFF/u);

  await expect(
    convertedPhoto(store, {
      file: path.join(fixtureDir, 'missing.tif'),
      info: source.info,
    }),
  ).rejects.toMatchObject({ code: 'ENOENT' });
});
