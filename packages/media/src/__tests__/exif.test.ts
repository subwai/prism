import { exifFrom, readExif, readExifWithXmp } from '#exif';
import { writeTags } from '@prism/file-tags';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { expect, onTestFinished, test } from 'vitest';

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'photo-exif-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  return root;
}

test('camera names leave out a make the model repeats, and missing tags stay missing', () => {
  expect(exifFrom({ Make: 'Canon', Model: 'Canon EOS R5' })).toEqual({ camera: 'Canon EOS R5' });
  expect(exifFrom({ Make: 'FUJIFILM', Model: 'X-T5' })).toEqual({ camera: 'FUJIFILM X-T5' });
  expect(exifFrom({ FNumber: 0, ISO: 'high', Make: ' ' })).toEqual({});
  expect(exifFrom()).toEqual({});
});

test('tags come from Windows, XMP and IPTC keywords, once each whatever their case', () => {
  const windows = Buffer.from('Sun;Sea\0', 'utf16le');
  expect(
    exifFrom({ Keywords: ['sun', 'Holiday'], XPKeywords: [...windows], subject: 'Sea' }),
  ).toEqual({
    tags: ['Sun', 'Sea', 'Holiday'],
  });
  expect(exifFrom({ XPKeywords: 'beach; ;family', subject: ['Beach'] })).toEqual({
    tags: ['beach', 'family'],
  });
});

test('photos are read with the keywords editors write in XMP', async () => {
  const root = await fixture();
  const file = path.join(root, 'tagged.jpg');
  const xmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:subject><rdf:Bag><rdf:li>beach</rdf:li><rdf:li>family</rdf:li></rdf:Bag></dc:subject></rdf:Description></rdf:RDF></x:xmpmeta>`;
  await writeFile(
    file,
    await sharp({ create: { background: 'red', channels: 3, height: 8, width: 8 } })
      .jpeg()
      .withExif({ IFD0: { Make: 'Canon', Model: 'EOS R5', XPKeywords: 'sunset' } })
      .withXmp(xmp)
      .toBuffer(),
  );
  expect(await readExif(file)).toEqual({
    camera: 'Canon EOS R5',
    tags: ['sunset', 'beach', 'family'],
  });
  const withXmp = await readExifWithXmp(file);
  expect(withXmp.exif).toEqual({
    camera: 'Canon EOS R5',
    tags: ['sunset', 'beach', 'family'],
  });
  expect(withXmp.xmp).toContain('<dc:subject>');
});

/** `jpeg` with segments of other software's data, about 64 KB each, before its details. */
function withDataFirst(jpeg: Buffer, segments: number) {
  const filler = Buffer.alloc(2 + 65_535);
  filler[0] = 0xff;
  filler[1] = 0xef;
  filler.writeUInt16BE(65_535, 2);
  return Buffer.concat([
    jpeg.subarray(0, 2),
    ...Array.from({ length: segments }, () => filler),
    jpeg.subarray(2),
  ]);
}

test('a JPEG whose details are past its first bytes is still read', async () => {
  const root = await fixture();
  const file = path.join(root, 'late.jpg');
  const jpeg = await sharp({ create: { background: 'red', channels: 3, height: 8, width: 8 } })
    .jpeg()
    .withExif({ IFD0: { Make: 'Canon', Model: 'EOS R5' } })
    .toBuffer();
  await writeFile(file, withDataFirst(jpeg, 2));
  expect(await readExif(file)).toEqual({ camera: 'Canon EOS R5' });
});

test('a JPEG longer than its first bytes is read from them', async () => {
  const root = await fixture();
  const file = path.join(root, 'large.jpg');
  const jpeg = await sharp({ create: { background: 'red', channels: 3, height: 8, width: 8 } })
    .jpeg()
    .withExif({ IFD0: { Make: 'Canon', Model: 'EOS R5' } })
    .toBuffer();
  // Pad past the 128 KB initial read window after the SOS/image bytes so only the start is read.
  await writeFile(file, Buffer.concat([jpeg, Buffer.alloc(140 * 1024)]));
  expect(await readExif(file)).toEqual({ camera: 'Canon EOS R5' });
});

test.each(['clip.mp4', 'clip.webm'])(
  'a video’s details are the rating and keywords it keeps in its file: %s',
  async (name) => {
    const file = path.join(await fixture(), name);
    await copyFile(createRequire(import.meta.url).resolve(`@prism/test-media/${name}`), file);
    await writeTags(file, { keywords: ['Beach', 'beach', 'sea'], rating: 5 });
    await expect(readExif(file)).resolves.toEqual({ rating: 5, tags: ['Beach', 'sea'] });
  },
);
