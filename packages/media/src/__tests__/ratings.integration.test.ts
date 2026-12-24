import { readExif } from '#exif';
import { closeExifTool, ratingsExifTool } from '#exiftool';
import {
  type NewRatedPhoto,
  ratingFrom,
  readXmpOfPhoto,
  rewritePhotoWithRating,
  writeNewPhotoWithRating,
  writeVideoRating,
} from '#ratings';
import {
  canTagPhoto,
  TagsError,
  writeFileTags,
  writeNewPhotoWithTags,
  writePhotoRating,
} from '@prism/file-tags';
import { copyFile, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, expect, onTestFinished, test } from 'vitest';

afterAll(() => closeExifTool());

const require = createRequire(import.meta.url);

async function folder() {
  const root = await mkdtemp(path.join(tmpdir(), 'photo-ratings-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  return root;
}

async function photo(name: string) {
  const file = path.join(await folder(), name);
  const image = sharp({ create: { background: 'red', channels: 3, height: 8, width: 8 } });
  await image.toFormat(path.extname(name).slice(1) as 'jpeg').toFile(file);
  return file;
}

/** The rating ExifTool reads from the photo's XMP. */
async function ratingExifToolReads(file: string) {
  const tags = await ratingsExifTool().readRaw(file, { readArgs: ['-XMP-xmp:Rating'] });
  return ratingFrom(tags.Rating);
}

/** Both readers' ratings of the photo: its details' rating, and ExifTool's. */
async function ratingsRead(file: string) {
  return { details: (await readExif(file)).rating, exifTool: await ratingExifToolReads(file) };
}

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

test.each(['jpeg', 'png', 'tiff', 'webp', 'avif', 'gif'])(
  'a %s photo with no XMP to rate in place is left as it is, and rated in a new file instead',
  async (format) => {
    const file = await photo(`photo.${format}`);
    const before = await readFile(file);
    await expect(writePhotoRating(file, 4)).resolves.toMatchObject({ kind: 'not-in-place' });
    expect((await readFile(file)).equals(before)).toBe(true);
    await rewritePhotoWithRating(file, 4);
    await expect(ratingsRead(file)).resolves.toEqual({ details: 4, exifTool: 4 });
    await rewritePhotoWithRating(file, null);
    await expect(ratingsRead(file)).resolves.toEqual({ details: undefined, exifTool: undefined });
  },
);

// The formats `@prism/file-tags` writes itself. ExifTool checks each one's work.
test.each(['jpeg', 'png'])(
  'the tags file-tags writes into a %s photo are what ExifTool and Prism read',
  async (format) => {
    const file = await photo(`photo.${format}`);
    expect(canTagPhoto(file)).toBe(true);
    const newFile = path.join(path.dirname(file), `new.${format}`);
    await writeNewPhotoWithTags({
      changes: {
        keywords: ['beach', 'Tom & Ann', '海辺'],
        rating: 4,
        siteCounts: { countedAt: new Date('2026-12-05T14:03:00Z'), likeCount: 340 },
      },
      newFile,
      photo: file,
    });
    const read = await ratingsExifTool().readRaw(newFile, {
      readArgs: ['-validate', '-warning', '-a', '-XMP:all'],
    });
    expect(read).toMatchObject({
      CountedAt: '2026:12:05 14:03:00Z',
      LikeCount: 340,
      Rating: 4,
      Subject: ['beach', 'Tom & Ann', '海辺'],
      Validate: 'OK',
    });
    const siteCounts = { countedMs: Date.parse('2026-12-05T14:03:00Z'), likeCount: 340 };
    await expect(readExif(newFile)).resolves.toMatchObject({ rating: 4, siteCounts });
    await expect(readXmpOfPhoto(newFile)).resolves.toMatchObject({ rating: 4 });
    const [before, after] = await Promise.all(
      [file, newFile].map((each) => sharp(each).raw().toBuffer()),
    );
    expect(after?.equals(before ?? Buffer.alloc(0))).toBe(true);
  },
);

test('a photo that isn’t what its name says is rated with ExifTool instead', async () => {
  const jpeg = await photo('photo.jpeg');
  const misnamed = path.join(path.dirname(jpeg), 'misnamed.png');
  await copyFile(jpeg, misnamed);
  const newFile = `${misnamed}-new`;
  await writeNewPhotoWithRating({ newFile, photo: misnamed, rating: 2 });
  await expect(ratingExifToolReads(newFile)).resolves.toBe(2);
});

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

test.each([
  ['MP4', 'clip.mp4', require.resolve('@prism/test-media/clip.mp4')],
  ['WebM', 'clip.webm', require.resolve('@prism/test-media/clip.webm')],
])(
  'a rating written into a %s video is read back as its details, and taken away again',
  async (_format, name, fixture) => {
    const file = path.join(await folder(), name);
    await copyFile(fixture, file);
    const before = await stat(file);
    await writeVideoRating(file, 3);
    await expect(readExif(file)).resolves.toEqual({ rating: 3 });
    expect((await stat(file)).ino).toBe(before.ino);
    await writeVideoRating(file, null);
    await expect(readExif(file)).resolves.toEqual({});
  },
);

test('a video that isn’t laid out as its format says has no details, and is refused a rating', async () => {
  const file = path.join(await folder(), 'broken.mp4');
  await writeFile(file, 'not a video');
  await expect(readExif(file)).resolves.toEqual({});
  await expect(writeVideoRating(file, 3)).rejects.toThrow(TagsError);
});

test('ExifTool reads the site counts file-tags writes into an MP4 video', async () => {
  const file = path.join(await folder(), 'clip.mp4');
  await copyFile(require.resolve('@prism/test-media/clip.mp4'), file);
  await writeFileTags(file, {
    siteCounts: {
      approvalPercent: 87.5,
      countedAt: new Date('2026-12-05T14:03:00Z'),
      dislikeCount: 12,
      likeCount: 340,
      viewCount: 51_000,
    },
  });
  const tags = await ratingsExifTool().readRaw(file, { readArgs: ['-XMP-prismSite:all'] });
  expect(tags).toMatchObject({
    ApprovalPercent: 87.5,
    CountedAt: '2026:12:05 14:03:00Z',
    DislikeCount: 12,
    LikeCount: 340,
    ViewCount: 51_000,
  });
});
