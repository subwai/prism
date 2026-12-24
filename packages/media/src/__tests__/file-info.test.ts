import { groupFileInfo, nameInWords, valueInWords } from '#file-info';
import { expect, test } from 'vitest';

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
