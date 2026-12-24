import { jpegFormat } from '#photos/jpeg/jpeg-format';
import { expectBytes, JFIF, jpegOf, segment } from '../../__tests__/jpeg-files.ts';
import { newPhotoOf } from '../../__tests__/photo-changes.ts';
import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';

/** An IPTC data set of the record for a photo's description. */
function dataSet(number: number, value: string): Buffer {
  const text = Buffer.from(value);
  return Buffer.concat([Buffer.from([0x1c, 2, number, 0, text.length]), text]);
}

const CITY = dataSet(90, 'Malmö');
const BEACH = dataSet(25, 'beach');
const SEA = dataSet(25, 'sea');

/** A Photoshop resource, padded to an even length as they all are. */
function resource(number: number, data: Buffer, name = ''): Buffer {
  const nameBytes = Buffer.alloc(name.length + (name.length % 2 === 0 ? 2 : 1));
  nameBytes.writeUInt8(name.length);
  nameBytes.write(name, 1);
  const header = Buffer.from([...Buffer.from('8BIM'), Math.floor(number / 256), number % 256]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  return Buffer.concat([header, nameBytes, length, data, Buffer.alloc(data.length % 2)]);
}

function iptc(...dataSets: Buffer[]): Buffer {
  return resource(0x04_04, Buffer.concat(dataSets));
}

/** The checksum of IPTC holding `dataSets`, by which Adobe's programs see if it changed. */
function checksum(...dataSets: Buffer[]): Buffer {
  const digest = createHash('md5').update(Buffer.concat(dataSets)).digest();
  return resource(0x04_25, digest);
}

function photoshop(...resources: Buffer[]): Buffer {
  return segment(0xed, Buffer.concat([Buffer.from('Photoshop 3.0\0'), ...resources]));
}

function withoutKeywords(photo: Buffer): Promise<Buffer> {
  return newPhotoOf(jpegFormat, photo, { replacesKeywords: true });
}

const RESOLUTION = resource(0x03_ed, Buffer.from('odd'), 'print');

test('keywords go from IPTC, with its checksum made right and all else kept', async () => {
  const all = [BEACH, CITY, SEA];
  const before = photoshop(RESOLUTION, iptc(...all), checksum(...all));
  const after = photoshop(RESOLUTION, iptc(CITY), checksum(CITY));
  const written = await withoutKeywords(jpegOf(JFIF, before));
  expectBytes(written, jpegOf(JFIF, after));
});

test('a checksum that was wrong stays wrong, as another program changed the IPTC', async () => {
  const wrong = checksum(SEA);
  const before = photoshop(iptc(BEACH, CITY), wrong);
  const after = photoshop(iptc(CITY), wrong);
  expectBytes(await withoutKeywords(jpegOf(before)), jpegOf(after));
});

test('IPTC with only keywords goes with its checksum, and a segment with nothing left too', async () => {
  const onlyKeywords = [iptc(BEACH, SEA), checksum(BEACH, SEA)];
  const some = await withoutKeywords(jpegOf(photoshop(...onlyKeywords, RESOLUTION)));
  expectBytes(some, jpegOf(photoshop(RESOLUTION)));
  const none = await withoutKeywords(jpegOf(JFIF, photoshop(...onlyKeywords)));
  expectBytes(none, jpegOf(JFIF));
});

test('IPTC without keywords, or keywords that aren’t replaced, stay as they are', async () => {
  const noKeywords = jpegOf(photoshop(iptc(CITY)));
  expect((await withoutKeywords(noKeywords)).equals(noKeywords)).toBe(true);
  const kept = jpegOf(photoshop(iptc(BEACH)));
  expect((await newPhotoOf(jpegFormat, kept, {})).equals(kept)).toBe(true);
});

const LONG_DATA_SET = Buffer.from([0x1c, 2, 202, 0x80, 4, 0, 0, 0, 1, 0]);
const NOT_DATA_SETS = Buffer.from('junk');
const CUT_SHORT = BEACH.subarray(0, -1);

test.each([
  ['a resource with another signature', photoshop(Buffer.from('JUNK00000000'))],
  ['a resource cut short', photoshop(iptc(BEACH).subarray(0, -4))],
  ['a resource’s header cut short', photoshop(iptc(BEACH).subarray(0, 9))],
  [
    'a resource whose name runs on',
    photoshop(Buffer.from('8BIM\u0004\u0004\u00FF00000', 'latin1')),
  ],
  ['IPTC twice', photoshop(iptc(BEACH), iptc(SEA))],
  ['IPTC that isn’t data sets', photoshop(iptc(NOT_DATA_SETS))],
  ['IPTC cut short', photoshop(iptc(CUT_SHORT))],
  ['a data set of the long kind', photoshop(iptc(LONG_DATA_SET))],
  ['Photoshop data of version 2.5', segment(0xed, 'Adobe_Photoshop2.5:')],
])('keywords aren’t taken out of a JPEG with %s', async (_problem, app13) => {
  await expect(withoutKeywords(jpegOf(app13))).rejects.toThrow('JPEG');
});
