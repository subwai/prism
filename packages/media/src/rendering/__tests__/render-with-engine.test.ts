import { conversions, convertedPhoto } from '#conversions';
import { encodePreview } from '#previews';
import { type ActiveAdjustments, activeAdjustments } from '#rendering/active-adjustments';
import {
  getRenderAcceleration,
  renderWithEngine,
  setRenderAcceleration,
} from '#rendering/render-with-engine';
import { encodeThumbnail } from '#thumbnails/generate-thumbnail';
import { extractRawPreview, renderPhoto } from '@prism/photo-engine';
import type { PhotoAdjustments } from '@prism/xmp-adjustments';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { beforeEach, expect, onTestFinished, test, vi } from 'vitest';

// The engine is a compiled addon with tests of its own. These check what Prism asks it for.
vi.mock(import('@prism/photo-engine'), () => ({
  extractRawPreview: vi.fn<typeof extractRawPreview>(),
  renderPhoto: vi.fn<typeof renderPhoto>(),
}));

const { signal } = new AbortController();
const bytes = Buffer.from('photo');
const crop = { angle: 2, bottom: 0.9, left: 0.1, right: 0.8, top: 0.2 };
const cropped: ActiveAdjustments = {
  hash: 'abc123',
  settings: { crop, hasSettings: true, schemaVersion: 1 },
};

/** A camera's JPEG, `width` pixels wide and few high, so encoding it stays quick. */
function jpeg(width: number): Promise<Buffer> {
  return sharp({ create: { background: '#4678ab', channels: 3, height: 8, width } })
    .jpeg()
    .toBuffer();
}

beforeEach(() => {
  vi.mocked(extractRawPreview).mockReset().mockResolvedValue(null);
  vi.mocked(renderPhoto)
    .mockReset()
    .mockImplementation((_bytes, { type }) =>
      Promise.resolve({ data: Buffer.from('rendered'), height: 2, type, width: 3 }),
    );
});

test('a RAW photo without edits shows the JPEG its camera made', async () => {
  vi.mocked(extractRawPreview).mockResolvedValue(await jpeg(3000));

  const thumbnail = await encodeThumbnail({ bytes, file: 'a.CR3' });
  await expect(sharp(thumbnail).metadata()).resolves.toMatchObject({ format: 'webp', width: 384 });
  await expect(encodePreview({ bytes, file: 'a.CR3' }, { signal })).resolves.toMatchObject({
    width: 2560,
  });
  expect(renderPhoto).not.toHaveBeenCalled();
});

test('a RAW photo is developed at half size when its camera made no JPEG large enough', async () => {
  await encodeThumbnail({ bytes, file: 'a.dng' });
  expect(renderPhoto).toHaveBeenLastCalledWith(bytes, {
    acceleration: 'auto',
    halfSize: true,
    maxEdge: 384,
    quality: 75,
    type: 'image/webp',
  });

  vi.mocked(extractRawPreview).mockResolvedValue(await jpeg(1600));
  await encodePreview({ bytes, file: 'a.dng' }, { format: 'jpeg', signal });
  expect(renderPhoto).toHaveBeenLastCalledWith(bytes, {
    acceleration: 'auto',
    halfSize: true,
    maxEdge: 2560,
    quality: 82,
    type: 'image/jpeg',
  });
});

test.each(['a.nef', 'a.jpg', 'a.tiff', 'a.png'])('%s shows its crop', async (file) => {
  const photo = { adjustments: cropped, bytes, file };
  await encodeThumbnail(photo);
  expect(renderPhoto).toHaveBeenLastCalledWith(bytes, expect.objectContaining({ crop }));
  await encodePreview(photo, { signal });
  expect(renderPhoto).toHaveBeenLastCalledWith(
    bytes,
    expect.objectContaining({ crop, maxEdge: 2560 }),
  );
  // The camera made its JPEG before the crop.
  expect(extractRawPreview).not.toHaveBeenCalled();
});

test('every setting the engine can show reaches it, and what it can’t is left out', async () => {
  const masks: PhotoAdjustments['masks'] = [
    {
      adjustments: { exposure: -0.5 },
      amount: 1,
      enabled: true,
      inverted: false,
      shapes: [
        {
          fullX: 0.5,
          fullY: 0,
          inverted: false,
          kind: 'linear',
          op: 'add',
          zeroX: 0.5,
          zeroY: 0.4,
        },
      ],
    },
  ];
  const shown = {
    color: { colorGrading: { shadowHue: 220, shadowSat: 20 }, vibrance: 30 },
    crop,
    curves: { parametric: { lights: 20 } },
    masks,
    tone: { exposure: 0.5 },
    vignette: { amount: -20 },
    whiteBalance: { kind: 'absolute', temperature: 5200, tint: 8 },
  } as const;
  const settings: PhotoAdjustments = {
    ...shown,
    hasSettings: true,
    metadata: { rating: 4 },
    schemaVersion: 1,
    unsupported: ['healing'],
  };
  await encodeThumbnail({ adjustments: { hash: 'abc123', settings }, bytes, file: 'a.dng' });
  const output = {
    acceleration: 'auto',
    halfSize: true,
    maxEdge: 384,
    quality: 75,
    type: 'image/webp',
  };
  expect(renderPhoto).toHaveBeenLastCalledWith(bytes, { ...output, ...shown });

  // The camera's own JPEG already has a white balance, so it gets all the others.
  const cameraJpeg = await jpeg(500);
  vi.mocked(extractRawPreview).mockResolvedValue(cameraJpeg);
  vi.mocked(renderPhoto).mockRejectedValueOnce(new Error('Can’t decode this photo.'));
  await encodeThumbnail({ adjustments: { hash: 'abc123', settings }, bytes, file: 'a.dng' });
  expect(renderPhoto).toHaveBeenLastCalledWith(cameraJpeg, {
    ...output,
    ...shown,
    whiteBalance: undefined,
  });
});

test('photos render on what the process was told to use, unless a render asks otherwise', async () => {
  onTestFinished(() => setRenderAcceleration('auto'));
  expect(getRenderAcceleration()).toBe('auto');
  setRenderAcceleration('cpu');
  const photo = { adjustments: cropped, bytes, file: 'a.jpg' };
  await encodeThumbnail(photo);
  expect(renderPhoto).toHaveBeenLastCalledWith(
    bytes,
    expect.objectContaining({ acceleration: 'cpu', crop }),
  );
  await renderWithEngine(photo, { acceleration: 'gpu', type: 'image/webp' });
  expect(renderPhoto).toHaveBeenLastCalledWith(
    bytes,
    expect.objectContaining({ acceleration: 'gpu', crop }),
  );
});

test('a photo with no edits, or in a format the engine can’t decode, never reaches the engine', async () => {
  await encodeThumbnail({ bytes: await jpeg(40), file: 'a.jpg' });
  await encodeThumbnail({ adjustments: cropped, bytes: await jpeg(40), file: 'a.webp' });
  expect(renderPhoto).not.toHaveBeenCalled();
});

test('a photo the engine can’t decode is cropped from a copy it can', async () => {
  const cameraJpeg = await jpeg(500);
  vi.mocked(extractRawPreview).mockResolvedValue(cameraJpeg);
  vi.mocked(renderPhoto).mockRejectedValueOnce(new Error('Can’t decode this photo.'));
  await encodeThumbnail({ adjustments: cropped, bytes, file: 'a.dng' });
  expect(renderPhoto).toHaveBeenLastCalledWith(cameraJpeg, expect.objectContaining({ crop }));

  vi.mocked(extractRawPreview).mockResolvedValue(null);
  vi.mocked(renderPhoto).mockRejectedValueOnce(new Error('Can’t decode this photo.'));
  await expect(encodeThumbnail({ bytes, file: 'a.dng' })).rejects.toThrow('Can’t decode');
});

test('the viewer’s conversions are kept apart by size and edits', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'photo-conversions-'));
  onTestFinished(() => rm(directory, { force: true, recursive: true }));
  const file = path.join(directory, 'a.jpg');
  await writeFile(file, bytes);
  const store = conversions((_key, work) => work(signal));
  const source = { adjustments: cropped, file, info: await stat(file) };

  const full = await convertedPhoto(store, source, 'full');
  expect(renderPhoto).toHaveBeenLastCalledWith(bytes, {
    acceleration: 'auto',
    crop,
    quality: 90,
    type: 'image/jpeg',
  });
  await expect(convertedPhoto(store, source, 'full')).resolves.toBe(full);
  await expect(convertedPhoto(store, source, 'preview')).resolves.not.toBe(full);
  const editedAgain = { ...source, adjustments: { ...cropped, hash: 'def456' } };
  await expect(convertedPhoto(store, editedAgain, 'full')).resolves.not.toBe(full);
});

test('a stored row holds edits only once they were read', () => {
  const adjustmentsJson = JSON.stringify(cropped.settings);
  expect(activeAdjustments({ adjustmentsHash: 'abc123', adjustmentsJson })).toEqual(cropped);
  expect(activeAdjustments({ adjustmentsHash: null, adjustmentsJson })).toBeNull();
  expect(activeAdjustments(null)).toBeNull();
});
