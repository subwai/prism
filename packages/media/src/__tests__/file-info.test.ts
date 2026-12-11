import { closeExifTool } from '#exiftool';
import { groupFileInfo, nameInWords, readFileInfo, valueInWords } from '#file-info';
import { rewritePhotoWithRating } from '#ratings';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, expect, onTestFinished, test } from 'vitest';

afterAll(() => closeExifTool());

const require = createRequire(import.meta.url);

/** A copy of the test media file `name` in a folder of its own, removed after the test. */
async function copyOf(name: string) {
  const root = await mkdtemp(path.join(tmpdir(), 'file-info-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  const file = path.join(root, name);
  await copyFile(require.resolve(`@prism/test-media/${name}`), file);
  return file;
}

test('fields are gathered into their groups, in the order ExifTool read them', () => {
  expect(
    // In the order ExifTool wrote them, which the groups keep.
    groupFileInfo(
      Object.fromEntries([
        ['SourceFile', '/Pictures/IMG_0001.JPG'],
        ['ExifTool:ExifToolVersion', 13.59],
        ['IFD0:Make', 'Canon'],
        ['IFD0:Model', 'Canon EOS R5'],
        ['ExifIFD:ExposureTime', '1/250'],
        ['IFD1:XResolution', 72],
        ['errors', []],
      ]),
    ),
  ).toEqual([
    {
      fields: [
        { name: 'Make', value: 'Canon' },
        { name: 'Model', value: 'Canon EOS R5' },
      ],
      name: 'IFD0',
    },
    { fields: [{ name: 'Exposure Time', value: '1/250' }], name: 'ExifIFD' },
    { fields: [{ name: 'X Resolution', value: '72' }], name: 'IFD1' },
  ]);
});

test('field names are split into words, keeping abbreviations whole', () => {
  expect(
    ['ExposureTime', 'GPSLatitude', 'FNumber', 'MIMEType', 'ImageUniqueID', 'ISO', 'Track1'].map(
      (name) => nameInWords(name),
    ),
  ).toEqual([
    'Exposure Time',
    'GPS Latitude',
    'F Number',
    'MIME Type',
    'Image Unique ID',
    'ISO',
    'Track1',
  ]);
});

test('values are written out to read', () => {
  expect(valueInWords(['isom', 'iso2', 'avc1'])).toBe('isom, iso2, avc1');
  expect(valueInWords(0.24)).toBe('0.24');
  expect(valueInWords(true)).toBe('true');
  expect(valueInWords('(Binary data 48213 bytes, use -b option to extract)')).toBe(
    'Binary data, 48213 bytes',
  );
  expect(valueInWords({ City: 'Reykjavík' })).toBe('{"City":"Reykjavík"}');
  expect(valueInWords(null)).toBe('');
});

test("a photo's info has what the file and its JPEG data say, and the rating in its XMP", async () => {
  const file = await copyOf('small.jpg');
  await rewritePhotoWithRating(file, 4);
  const groups = await readFileInfo(file);
  const field = (group: string, name: string) =>
    groups.find((each) => each.name === group)?.fields.find((each) => each.name === name)?.value;
  expect(field('System', 'File Name')).toBe('small.jpg');
  expect(field('File', 'MIME Type')).toBe('image/jpeg');
  expect(field('Composite', 'Image Size')).toBe('600x400');
  expect(field('XMP-xmp', 'Rating')).toBe('4');
  expect(groups.some((group) => group.name === 'ExifTool')).toBe(false);
});

test("a video's info has its tracks", async () => {
  const file = await copyOf('clip.mp4');
  const groups = await readFileInfo(file);
  const track = groups.find((group) => group.name === 'Track1');
  expect(track?.fields).toContainEqual({ name: 'Image Width', value: '320' });
});

test('a file that is gone fails to read', async () => {
  const file = await copyOf('small.jpg');
  await rm(file);
  await expect(readFileInfo(file)).rejects.toThrow();
});
