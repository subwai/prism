import { readExif } from '#exif';
import { closeExifTool, exifToolProgram } from '#exiftool';
import { readXmpOfPhoto, writeNewPhotoWithRating } from '#ratings';
import { photo, ratingExifToolReads } from './photos-to-rate.ts';
import { readTags, TagsError, writeTags } from '@prism/file-tags';
import { writeNewPhoto } from '@prism/file-tags/internals';
import { createHash } from 'node:crypto';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, expect, test } from 'vitest';

// `@prism/file-tags` has ExifTool take over the photos it refuses. It is tested here because this
// package has ExifTool. Starting ExifTool takes several seconds under parallel CI load.
const EXIFTOOL_TIMEOUT_MS = 20_000;

afterAll(() => closeExifTool());

const TAGS = {
  isRatedBySite: true,
  // What XML has to escape, letters that aren't Latin, and a comma, which some programs split at.
  keywords: ['Tom & Ann <3', '海辺', 'Paris, France', '&lt;'],
  rating: 4 as const,
  siteCounts: {
    approvalPercent: 87.5,
    countedAt: new Date('2026-12-05T14:03:00Z'),
    likeCount: 340,
  },
};

/** What to add to the end of a photo for file-tags to refuse to write it. */
const REFUSED_ENDINGS: Record<string, Buffer> = {
  // An empty box like the notes Samsung's phones add.
  avif: Buffer.from('\0\0\0\bsefd', 'latin1'),
  heic: Buffer.from('\0\0\0\bsefd', 'latin1'),
  // How a photo with sound of an older Samsung phone ends.
  jpeg: Buffer.from('soundQDIOBS'),
};

/** A photo that file-tags refuses to write anew, and a name for the new one beside it. */
async function refusedPhoto(format: string) {
  const file = await photo(`photo.${format}`);
  await appendFile(file, REFUSED_ENDINGS[format] ?? '');
  return { newFile: path.join(path.dirname(file), `new.${format}`), photo: file };
}

test.each(['avif', 'heic', 'jpeg'])(
  'every tag is written into a %s photo file-tags refuses, and then replaced',
  async (format) => {
    const files = await refusedPhoto(format);
    const exifTool = await exifToolProgram();
    const before = await readFile(files.photo);
    const { isRatedBySite: _isRatedBySite, ...changes } = TAGS;
    const all = { ...changes, source: 'site' as const };
    await expect(writeNewPhoto({ ...files, changes: all })).rejects.toThrow(TagsError);
    await writeNewPhoto({ ...files, changes: all, exifTool });
    await expect(readTags(files.newFile)).resolves.toEqual(TAGS);
    await expect(readExif(files.newFile)).resolves.toMatchObject({ rating: 4 });
    expect((await readFile(files.photo)).equals(before)).toBe(true);

    const last = `${files.newFile}-last.${format}`;
    await writeNewPhoto({
      changes: { keywords: ['one'], rating: 1, siteCounts: null },
      exifTool,
      newFile: last,
      photo: files.newFile,
    });
    await expect(readTags(last)).resolves.toEqual({
      isRatedBySite: false,
      keywords: ['one'],
      rating: 1,
    });
  },
  EXIFTOOL_TIMEOUT_MS,
);

test(
  'another program can change a photo file-tags refuses where it is',
  async () => {
    const { photo: file } = await refusedPhoto('heic');
    const exifTool = await exifToolProgram();
    await expect(writeTags(file, { rating: 3 })).rejects.toThrow(TagsError);
    await writeTags(file, { rating: 3 }, { exifTool });
    await writeTags(file, { addKeywords: ['beach'] }, { exifTool });
    await expect(readTags(file)).resolves.toMatchObject({ keywords: ['beach'], rating: 3 });
  },
  EXIFTOOL_TIMEOUT_MS,
);

test(
  'a photo file-tags refuses is rated by Prism, whatever its name, and unrated',
  async () => {
    const { photo: file } = await refusedPhoto('avif');
    const misnamed = path.join(path.dirname(file), 'misnamed.jpg');
    await writeFile(misnamed, await readFile(file));
    const rated = path.join(path.dirname(file), 'rated.avif');
    await writeNewPhotoWithRating({ newFile: rated, photo: misnamed, rating: 5 });
    await expect(ratingExifToolReads(rated)).resolves.toBe(5);
    const unrated = path.join(path.dirname(file), 'unrated.avif');
    await writeNewPhotoWithRating({ newFile: unrated, photo: rated, rating: null });
    await expect(ratingExifToolReads(unrated)).resolves.toBeUndefined();
  },
  EXIFTOOL_TIMEOUT_MS,
);

/** A segment of a JPEG that holds XMP: its marker, its length, `name` and `content`. */
function xmpSegment(name: string, content: Buffer): Buffer {
  const header = Buffer.from([0xff, 0xe1, 0, 0]);
  const named = Buffer.concat([Buffer.from(`${name}\0`), content]);
  header.writeUInt16BE(named.length + 2, 2);
  return Buffer.concat([header, named]);
}

/** XMP whose one description has `attributes`. */
function packetOf(attributes: string): Buffer {
  return Buffer.from(
    `<x:xmpmeta xmlns:x='adobe:ns:meta/'><rdf:RDF xmlns:rdf='http://www.w3.org/1999/02/22-rdf-syntax-ns#'><rdf:Description rdf:about='' ${attributes}/></rdf:RDF></x:xmpmeta>`,
  );
}

test(
  'the details reader has ExifTool read a photo file-tags refuses to read',
  async () => {
    const file = await photo('photo.jpeg');
    const jpeg = await readFile(file);
    const name = 'http://ns.adobe.com/xap/1.0/';
    const packets = ["xmlns:xmp='http://ns.adobe.com/xap/1.0/' xmp:Rating='4'", ''].map(
      (attributes) => xmpSegment(name, packetOf(attributes)),
    );
    await writeFile(file, Buffer.concat([jpeg.subarray(0, 2), ...packets, jpeg.subarray(2)]));
    await expect(readTags(file)).rejects.toThrow(TagsError);
    await expect(readXmpOfPhoto(file)).resolves.toMatchObject({ rating: 4 });
  },
  EXIFTOOL_TIMEOUT_MS,
);

test(
  'a depth map in a JPEG’s further XMP is kept',
  async () => {
    const { newFile, photo: file } = await refusedPhoto('jpeg');
    const image = await readFile(await photo('photo.jpeg'));
    const depthMap = 'RGVwdGg'.repeat(20);
    const further = packetOf(
      `xmlns:GDepth='http://ns.google.com/photos/1.0/depthmap/' GDepth:Data='${depthMap}'`,
    );
    // The first packet names the second by its checksum.
    const checksum = createHash('md5').update(further).digest('hex').toUpperCase();
    const first = packetOf(
      `xmlns:xmpNote='http://ns.adobe.com/xmp/note/' xmpNote:HasExtendedXMP='${checksum}'`,
    );
    const lengthAndPlace = Buffer.alloc(8);
    lengthAndPlace.writeUInt32BE(further.length);
    const piece = Buffer.concat([Buffer.from(checksum), lengthAndPlace, further]);
    await writeFile(
      file,
      Buffer.concat([
        image.subarray(0, 2),
        xmpSegment('http://ns.adobe.com/xap/1.0/', first),
        xmpSegment('http://ns.adobe.com/xmp/extension/', piece),
        image.subarray(2),
        REFUSED_ENDINGS['jpeg'] ?? Buffer.alloc(0),
      ]),
    );
    await writeNewPhotoWithRating({ newFile, photo: file, rating: 3 });
    await expect(ratingExifToolReads(newFile)).resolves.toBe(3);
    expect((await readFile(newFile)).includes(depthMap)).toBe(true);
  },
  EXIFTOOL_TIMEOUT_MS,
);
