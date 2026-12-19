import { fileInfoAsText, filterFileInfo, summaryOf } from '#data/file-info';
import type { FileInfoGroup } from '@prism/shared';
import { expect, test } from 'vitest';

const ifd0: FileInfoGroup = {
  fields: [
    { name: 'Make', value: 'Canon' },
    { name: 'Model', value: 'Canon EOS R5' },
  ],
  name: 'IFD0',
};
const exif: FileInfoGroup = {
  fields: [
    { name: 'Exposure Time', value: '1/250' },
    { name: 'Date Time Original', value: '2024:06:12 21:14:03' },
  ],
  name: 'ExifIFD',
};
const xmp: FileInfoGroup = { fields: [{ name: 'Rating', value: '4' }], name: 'XMP-xmp' };
const groups = [ifd0, exif, xmp];

test("a photo's summary has only what the catalog knows of it", () => {
  expect(summaryOf({ id: 'a.jpg', kind: 'image', name: 'a.jpg', parentId: '.' })).toEqual([
    { name: 'Kind', value: 'Photo' },
  ]);
  const summary = summaryOf({
    exif: { camera: 'Canon EOS R5', iso: 400, lens: 'RF 50mm F1.8', tags: ['Iceland', 'Dusk'] },
    id: 'a.jpg',
    kind: 'image',
    metadata: { accessedMs: 0, createdMs: 0, modifiedMs: 0, size: 2048 },
    name: 'a.jpg',
    parentId: '.',
    rating: 4,
  });
  expect(summary.map(({ name }) => name)).toEqual([
    'Kind',
    'Size',
    'Modified',
    'Camera',
    'Lens',
    'Keywords',
    'Rating',
  ]);
  expect(summary).toContainEqual({ name: 'Camera', value: 'Canon EOS R5 · ISO 400' });
  expect(summary).toContainEqual({ name: 'Keywords', value: 'Iceland, Dusk' });
  expect(summary).toContainEqual({ name: 'Rating', value: '4 of 5 stars' });
});

test('the filter keeps the fields whose name or value matches, ignoring spaces and case', () => {
  expect(filterFileInfo(groups, 'datetimeoriginal')).toEqual([
    { fields: exif.fields.slice(1), name: 'ExifIFD' },
  ]);
  expect(filterFileInfo(groups, 'canon')).toEqual([ifd0]);
});

test('the filter keeps every field of a group whose name matches', () => {
  expect(filterFileInfo(groups, 'xmp')).toEqual([xmp]);
});

test('an empty filter keeps everything, and one that matches nothing keeps nothing', () => {
  expect(filterFileInfo(groups, '  ')).toBe(groups);
  expect(filterFileInfo(groups, 'GPS')).toEqual([]);
});

test('the info copies as plain text, a block per group', () => {
  expect(fileInfoAsText([ifd0, exif])).toBe(
    [
      '[IFD0]',
      'Make: Canon',
      'Model: Canon EOS R5',
      '',
      '[ExifIFD]',
      'Exposure Time: 1/250',
      'Date Time Original: 2024:06:12 21:14:03',
    ].join('\n'),
  );
});
