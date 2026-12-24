import { readExif } from '#exif';
import { closeExifTool, ratingsExifTool } from '#exiftool';
import { writeFileTags } from '@prism/file-tags';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, expect, onTestFinished, test } from 'vitest';

afterAll(() => closeExifTool());

const SITE_NAMESPACE = 'https://github.com/subwai/prism/ns/site/1.0/';

const COUNTED_AT = Date.parse('2026-12-05T14:03:00Z');

async function folder() {
  const root = await mkdtemp(path.join(tmpdir(), 'photo-site-counts-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  return root;
}

/** An XMP packet whose one description binds `namespace` to `prefix` and holds `properties`. */
function xmpPacket(prefix: string, namespace: string, properties: Record<string, string>) {
  const values = Object.entries(properties)
    .map(([name, value]) => `<${prefix}:${name}>${value}</${prefix}:${name}>`)
    .join('');
  return `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:${prefix}="${namespace}">${values}</rdf:Description></rdf:RDF></x:xmpmeta>`;
}

/**
 * A small photo in `format` that keeps `xmp`, written whole by ExifTool, which writes XMP into
 * every format the library shows.
 */
async function photoWithXmp(format: string, xmp: string) {
  const root = await folder();
  const file = path.join(root, `photo.${format}`);
  const packet = path.join(root, 'packet.xmp');
  await sharp({ create: { background: 'red', channels: 3, height: 8, width: 8 } })
    .toFormat(format as 'jpeg')
    .toFile(file);
  await writeFile(packet, xmp);
  await ratingsExifTool().write(
    file,
    {},
    { writeArgs: [`-XMP<=${packet}`, '-overwrite_original'] },
  );
  return file;
}

const COUNTS = {
  ApprovalPercent: '87.5',
  CountedAt: '2026-12-05T14:03:00Z',
  DislikeCount: '12',
  LikeCount: '340',
  ViewCount: '51000',
};

// JPEG, PNG and TIFF are read with exifr, the others with ExifTool.
test.each(['jpeg', 'png', 'tiff', 'webp', 'avif', 'gif'])(
  'a %s photo’s details hold the site counts its XMP keeps',
  async (format) => {
    const file = await photoWithXmp(format, xmpPacket('prismSite', SITE_NAMESPACE, COUNTS));
    expect((await readExif(file)).siteCounts).toEqual({
      approvalPercent: 87.5,
      countedMs: COUNTED_AT,
      likeCount: 340,
      viewCount: 51_000,
    });
  },
);

test('site counts are found by their namespace, whatever prefix the file gives it', async () => {
  const file = await photoWithXmp('jpeg', xmpPacket('site', SITE_NAMESPACE, COUNTS));
  expect((await readExif(file)).siteCounts?.likeCount).toBe(340);
});

test('a count of the same name in another namespace is no site count', async () => {
  const file = await photoWithXmp(
    'jpeg',
    xmpPacket('other', 'https://example.com/ns/1.0/', COUNTS),
  );
  expect((await readExif(file)).siteCounts).toBeUndefined();
});

test('counts that don’t say when they were counted are no counts', async () => {
  const { CountedAt: _countedAt, ...undated } = COUNTS;
  const file = await photoWithXmp('jpeg', xmpPacket('prismSite', SITE_NAMESPACE, undated));
  expect(await readExif(file)).toEqual({});
});

test('the date ExifTool writes counts as one', async () => {
  const counts = { CountedAt: '2026:12:05 14:03:00Z', ViewCount: '9' };
  const file = await photoWithXmp('webp', xmpPacket('prismSite', SITE_NAMESPACE, counts));
  expect((await readExif(file)).siteCounts).toEqual({ countedMs: COUNTED_AT, viewCount: 9 });
});

test.each([
  ['MP4', 'clip.mp4'],
  ['WebM', 'clip.webm'],
])('a %s video’s details hold the site counts it keeps', async (_format, name) => {
  const file = path.join(await folder(), name);
  await copyFile(createRequire(import.meta.url).resolve(`@prism/test-media/${name}`), file);
  await writeFileTags(file, {
    siteCounts: { countedAt: new Date(COUNTED_AT), dislikeCount: 2, likeCount: 30 },
  });
  await expect(readExif(file)).resolves.toEqual({
    siteCounts: { countedMs: COUNTED_AT, likeCount: 30 },
  });
});
