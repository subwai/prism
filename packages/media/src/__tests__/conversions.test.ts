import { conversions, convertedPhoto } from '#conversions';
import { DECODING } from '#decoding';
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
  return { ...real, default: Object.assign(vi.fn(real.default), real.default) };
});

let fixtureDir = '';
const fixture = (name: string) => path.join(fixtureDir, name);

async function convertFile(name: string, controller = new AbortController()) {
  const file = fixture(name);
  const store = conversions((_key, work) => work(controller.signal));
  return { converted: await convertedPhoto(store, { file, info: await stat(file) }, 'full'), file };
}

beforeAll(async () => {
  fixtureDir = await mkdtemp(path.join(tmpdir(), 'tiff-conversions-'));
  await Promise.all([
    sharp({ create: { background: '#4678ab', channels: 3, height: 16, width: 32 } })
      .withMetadata({ orientation: 6 })
      .tiff()
      .toFile(fixture('rotated.tif')),
    sharp({ create: { background: 'rgba(70, 120, 171, 1)', channels: 4, height: 8, width: 16 } })
      .tiff({ compression: 'lzw' })
      .toFile(fixture('opaque-alpha.tif')),
    sharp({ create: { background: 'rgba(70, 120, 171, 0.5)', channels: 4, height: 8, width: 16 } })
      .tiff({ compression: 'lzw' })
      .toFile(fixture('transparent.tiff')),
  ]);
});

afterAll(() => rm(fixtureDir, { force: true, recursive: true }));

beforeEach(() => {
  vi.mocked(readFile).mockClear();
  vi.mocked(sharp).mockClear();
});

test.each([
  {
    checkP3: true,
    meta: { format: 'jpeg', height: 32, width: 16 },
    name: 'rotated.tif',
    type: 'image/jpeg',
  },
  {
    checkP3: false,
    meta: { format: 'jpeg', height: 8, width: 16 },
    name: 'opaque-alpha.tif',
    type: 'image/jpeg',
  },
  {
    checkP3: false,
    meta: { format: 'png', hasAlpha: true, height: 8, width: 16 },
    name: 'transparent.tiff',
    type: 'image/png',
  },
])('converts $name with a single read into memory', async ({ checkP3, meta, name, type }) => {
  const controller = new AbortController();
  const { converted, file } = await convertFile(name, controller);

  expect(converted.type).toBe(type);
  expect(vi.mocked(readFile)).toHaveBeenCalledTimes(1);
  expect(vi.mocked(readFile)).toHaveBeenCalledWith(file, { signal: controller.signal });

  const readBytes = await vi.mocked(readFile).mock.results[0]?.value;
  expect(readBytes).toBeInstanceOf(Uint8Array);
  expect(vi.mocked(sharp).mock.calls).toEqual([
    [readBytes, DECODING],
    [readBytes, DECODING],
  ]);

  const metadata = await sharp(converted.data).metadata();
  expect(metadata).toMatchObject(meta);
  if (checkP3) {
    const p3 = await sharp(readBytes as Uint8Array)
      .autoOrient()
      .withIccProfile('p3')
      .jpeg()
      .toBuffer();
    expect(metadata.icc).toEqual((await sharp(p3).metadata()).icc);
  }
});

test('aborts before, during, or after reading without invoking Sharp', async () => {
  const before = new AbortController();
  before.abort(new Error('scrolled away'));
  await expect(convertFile('rotated.tif', before)).rejects.toThrow('scrolled away');
  expect(vi.mocked(readFile)).not.toHaveBeenCalled();
  expect(vi.mocked(sharp)).not.toHaveBeenCalled();

  const during = new AbortController();
  vi.mocked(readFile).mockImplementationOnce((_path, options) => {
    const signal = (options as { signal?: AbortSignal } | undefined)?.signal;
    return new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      during.abort(new Error('cancelled during read'));
    });
  });
  await expect(convertFile('rotated.tif', during)).rejects.toThrow('cancelled during read');
  expect(vi.mocked(readFile)).toHaveBeenCalledTimes(1);
  expect(vi.mocked(sharp)).not.toHaveBeenCalled();

  vi.mocked(readFile).mockClear();
  const after = new AbortController();
  const realReadFile = vi.mocked(readFile).getMockImplementation();
  if (!realReadFile) {
    throw new Error('Expected real readFile implementation');
  }
  vi.mocked(readFile).mockImplementationOnce(async (...args) => {
    const result = await realReadFile(...args);
    after.abort(new Error('cancelled after read'));
    return result;
  });
  await expect(convertFile('rotated.tif', after)).rejects.toThrow('cancelled after read');
  expect(vi.mocked(readFile)).toHaveBeenCalledTimes(1);
  expect(vi.mocked(sharp)).not.toHaveBeenCalled();
});

test('caches converted TIFFs and rejects missing or unsupported files', async () => {
  const store = conversions((_key, work) => work(new AbortController().signal));
  const source = { file: fixture('rotated.tif'), info: await stat(fixture('rotated.tif')) };

  const first = await convertedPhoto(store, source, 'full');
  expect(await convertedPhoto(store, source, 'full')).toBe(first);
  expect(vi.mocked(readFile)).toHaveBeenCalledTimes(1);

  await expect(
    convertedPhoto(store, { file: fixture('photo.jpg'), info: source.info }, 'full'),
  ).rejects.toThrow(/without converting/u);
  await expect(
    convertedPhoto(store, { file: fixture('missing.tif'), info: source.info }, 'full'),
  ).rejects.toMatchObject({ code: 'ENOENT' });
});
