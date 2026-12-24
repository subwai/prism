import { encodeBox } from '#iso-bmff';
import { heifFormat } from '#photos/heif/heif';
import { TagsError } from '#tags-error';
import { FRAMES } from '../../../__tests__/files.ts';
import { newPhotoOf } from '../../__tests__/photo-changes.ts';
import {
  heifOf,
  IMAGES,
  NEW,
  numberIn,
  OLD,
  PHOTO,
  versionedBox,
  XMP_TYPE,
  xmpItem,
} from './heif-files.ts';
import { expect, test } from 'vitest';

// The photos that are left to ExifTool, each refused before anything is written.

/** `photo` with the bytes `from`, in hexadecimal, made `to`, where they first are. */
function patched(photo: Buffer, from: string, to: string): Buffer {
  const at = photo.indexOf(from, 0, 'hex');
  if (at === -1) {
    throw new Error('The photo has no such bytes.');
  }
  const copy = Buffer.from(photo);
  copy.write(to, at, 'hex');
  return copy;
}

const WITH_XMP = heifOf({ items: [...IMAGES, xmpItem(OLD)] });
/** How the entry of the XMP, item 6, starts in the box that places the items. */
const XMP_ENTRY = '0006000000000001';
const xmpOffset = WITH_XMP.readUInt32BE(WITH_XMP.indexOf(XMP_ENTRY, 0, 'hex') + 8);
const offsetIn = (offset: number) => `${XMP_ENTRY}${numberIn(offset, 4).toString('hex')}`;

const samsungNotes = encodeBox('sefd', FRAMES);

const REFUSED: [string, Buffer, string][] = [
  ['isn’t HEIF', Buffer.from('GIF89a, not a HEIF photo'), 'doesn’t fit'],
  ['is empty', Buffer.alloc(0), 'isn’t a HEIF'],
  ['starts with another box', encodeBox('free', FRAMES), 'isn’t a HEIF'],
  ['has no meta box', encodeBox('ftyp', Buffer.from('heic\0\0\0\0')), 'isn’t a HEIF'],
  [
    'has two XMP packets',
    heifOf({ items: [PHOTO, xmpItem(OLD), xmpItem(NEW, { id: 9 })] }),
    'more than one XMP',
  ],
  [
    'has two items of one number',
    heifOf({ items: [PHOTO, xmpItem(OLD, { id: 1 })] }),
    'the same number',
  ],
  [
    'has XMP that describes nothing',
    heifOf({ items: [PHOTO, xmpItem(OLD, { describes: undefined })] }),
    'which image',
  ],
  [
    'has compressed XMP',
    heifOf({ items: [PHOTO, xmpItem(OLD, { type: `${XMP_TYPE}deflate\0` })] }),
    'compressed',
  ],
  ['has encrypted XMP', patched(WITH_XMP, '000600006d696d65', '000600016d696d65'), 'encrypted'],
  [
    'is an image sequence',
    heifOf({ afterImage: [encodeBox('moov', FRAMES)], items: IMAGES }),
    'moov',
  ],
  ['is signed', heifOf({ beforeImage: [encodeBox('uuid', FRAMES)], items: IMAGES }), 'uuid'],
  ['has Samsung’s notes', heifOf({ afterImage: [samsungNotes], items: IMAGES }), 'sefd'],
  [
    'has two meta boxes',
    heifOf({ afterImage: [versionedBox('meta', 0)], items: IMAGES }),
    'one `meta`',
  ],
  ['has encrypted items', heifOf({ inMeta: [encodeBox('ipro', FRAMES)], items: IMAGES }), 'ipro'],
  ['has a meta box for no picture', patched(WITH_XMP, '70696374', '6d647461'), 'a picture'],
  ['gives no lengths', heifOf({ items: IMAGES, sizes: '4000' }), 'how long'],
  ['has odd sizes of numbers', patched(WITH_XMP, '010000004400', '010000005400'), 'unknown size'],
  ['has XMP made from other items', patched(WITH_XMP, XMP_ENTRY, '0006000200000001'), 'from other'],
  ['has XMP in another file', patched(WITH_XMP, XMP_ENTRY, '0006000000010001'), 'another file'],
  [
    'has XMP that shares bytes with its EXIF',
    patched(WITH_XMP, offsetIn(xmpOffset), offsetIn(xmpOffset - 2)),
    'share their bytes',
  ],
  [
    'has XMP in its meta box',
    patched(WITH_XMP, offsetIn(xmpOffset), offsetIn(40)),
    'in its `meta`',
  ],
  ['is cut short in its image', heifOf({ items: IMAGES }).subarray(0, -1), 'doesn’t fit'],
  ['is cut short in its meta box', heifOf({ items: IMAGES }).subarray(0, 200), 'doesn’t fit'],
];

test.each(REFUSED)('a file that %s is refused', async (_problem, photo, reason) => {
  const plan = newPhotoOf(heifFormat, photo, { packet: NEW });
  await expect(plan).rejects.toThrow(TagsError);
  await expect(plan).rejects.toThrow(reason);
});
