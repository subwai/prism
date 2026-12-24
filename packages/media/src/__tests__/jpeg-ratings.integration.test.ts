import { readExif } from '#exif';
import { closeExifTool, ratingsExifTool } from '#exiftool';
import { type NewRatedPhoto, rewritePhotoWithRating, writeNewPhotoWithRating } from '#ratings';
import { photo, ratingsRead } from './photos-to-rate.ts';
import { writeNewPhotoWithTags, writePhotoRating } from '@prism/file-tags';
import { copyFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, expect, test } from 'vitest';

afterAll(() => closeExifTool());

/** Rates a copy of `photo` at `newFile` with ExifTool, as is done for a photo file-tags refuses. */
async function rewriteWithExifTool({ newFile, photo: original, rating }: NewRatedPhoto) {
  await copyFile(original, newFile);
  await rewritePhotoWithRating(newFile, rating);
}

/** A packet as Lightroom writes one, its rating an attribute, with room for edits. */
const LIGHTROOM_PACKET = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:Rating="2"
    xmlns:MicrosoftPhoto="http://ns.microsoft.com/photo/1.0" MicrosoftPhoto:Rating="25"/>
 </rdf:RDF>
</x:xmpmeta>
${' '.repeat(200)}
<?xpacket end="w"?>`;

test.each([
  ['file-tags', writeNewPhotoWithRating],
  ['ExifTool', rewriteWithExifTool],
])('a JPEG %s rated in a new file is rated in place after', async (_writer, writeNewPhoto) => {
  const original = await photo('photo.jpeg');
  const file = path.join(path.dirname(original), 'rated.jpeg');
  // Both leave room in the XMP they write, as most apps do.
  await writeNewPhoto({ newFile: file, photo: original, rating: 3 });
  await expect(ratingsRead(file)).resolves.toEqual({ details: 3, exifTool: 3 });
  const { ino, size } = await stat(file);
  for (const rating of [5, null, 1] as const) {
    await expect(writePhotoRating(file, rating)).resolves.toMatchObject({ kind: 'in-place' });
    await expect(ratingsRead(file)).resolves.toEqual({
      details: rating ?? undefined,
      exifTool: rating ?? undefined,
    });
  }
  // Written where it is, at its length.
  expect(await stat(file)).toMatchObject({ ino, size });
});

test('a JPEG Lightroom rated is rated in place, without the site’s mark', async () => {
  const file = await photo('photo.jpeg');
  const packet = path.join(path.dirname(file), 'packet.xmp');
  await writeFile(packet, LIGHTROOM_PACKET);
  await ratingsExifTool().write(
    file,
    {},
    { writeArgs: [`-XMP<=${packet}`, '-overwrite_original'] },
  );
  const { size } = await stat(file);
  await expect(writePhotoRating(file, 4)).resolves.toMatchObject({ kind: 'in-place' });
  await expect(ratingsRead(file)).resolves.toEqual({ details: 4, exifTool: 4 });
  const percent = await ratingsExifTool().readRaw(file, {
    readArgs: ['-XMP-microsoft:RatingPercent'],
  });
  expect(percent).not.toHaveProperty('RatingPercent');
  expect((await stat(file)).size).toBe(size);
});

test('a JPEG Windows rated in EXIF is rated in place, which takes the EXIF rating out', async () => {
  const file = await photo('photo.jpeg');
  await ratingsExifTool().write(
    file,
    {},
    { writeArgs: ['-EXIF:Rating=2', '-XMP-xmp:Rating=2', '-overwrite_original'] },
  );
  await expect(writePhotoRating(file, 5)).resolves.toMatchObject({ kind: 'in-place' });
  await expect(ratingsRead(file)).resolves.toEqual({ details: 5, exifTool: 5 });
  const exif = await ratingsExifTool().readRaw(file, {
    readArgs: ['-validate', '-warning', '-EXIF:Rating'],
  });
  expect(exif).toMatchObject({ Validate: 'OK' });
  expect(exif).not.toHaveProperty('Rating');
});

test('new keywords in a JPEG replace those in EXIF and IPTC, and its other details stay', async () => {
  const file = await photo('photo.jpeg');
  await ratingsExifTool().write(
    file,
    {},
    {
      writeArgs: [
        '-EXIF:Make=Canon',
        '-EXIF:XPKeywords=old one',
        '-IPTC:City=Lund',
        '-IPTC:Keywords=old two',
        '-IPTC:Keywords=old three',
        '-Photoshop:IPTCDigest=new',
        '-overwrite_original',
      ],
    },
  );
  await expect(readExif(file)).resolves.toMatchObject({
    tags: ['old one', 'old two', 'old three'],
  });
  const newFile = path.join(path.dirname(file), 'new.jpeg');
  await writeNewPhotoWithTags({ changes: { keywords: ['new'] }, newFile, photo: file });
  await expect(readExif(newFile)).resolves.toEqual({ camera: 'Canon', tags: ['new'] });
  const read = await ratingsExifTool().readRaw(newFile, {
    readArgs: ['-validate', '-warning', '-a', '-City', '-IPTCDigest', '-CurrentIPTCDigest'],
  });
  expect(read).toMatchObject({ City: 'Lund', Validate: 'OK' });
  // Adobe's programs would otherwise take the IPTC to be newer than the XMP.
  expect(read).toHaveProperty(
    'IPTCDigest',
    (read as { CurrentIPTCDigest?: unknown }).CurrentIPTCDigest,
  );
});
