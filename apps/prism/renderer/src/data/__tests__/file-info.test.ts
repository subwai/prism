import { filterFileInfo } from '#data/file-info';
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
