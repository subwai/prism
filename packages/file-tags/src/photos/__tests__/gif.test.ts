import { gifFormat } from '#photos/gif';
import {
  applicationExtension,
  COMMENT,
  DELAY,
  GIF_TRAILER,
  gifHeader,
  gifImage,
  gifOf,
  LOOP,
  xmpExtension,
} from './gif-files.ts';
import { newPhotoOf, packetWith, xmpIn } from './photo-changes.ts';
import { readsForXmp } from './read-counts.ts';
import { expect, test } from 'vitest';

const OLD = packetWith("xmp:Rating='2'");
const NEW = packetWith("xmp:Rating='5' xmp:Label='海辺, a longer packet than the old one'");
const IMAGE = gifImage();
const FRAMES = [DELAY, IMAGE, DELAY, IMAGE];
const PROFILE = applicationExtension('ICCRGBG1012', Buffer.alloc(600, 7));

test.each([
  [
    'right after the colours of a still image',
    [COMMENT, IMAGE],
    [xmpExtension(NEW), COMMENT, IMAGE],
  ],
  ['after what makes an animation repeat', [LOOP, ...FRAMES], [LOOP, xmpExtension(NEW), ...FRAMES]],
  ['ahead of a colour profile', [PROFILE, IMAGE], [xmpExtension(NEW), PROFILE, IMAGE]],
])('XMP goes %s in a GIF that has none', async (_place, before, after) => {
  const written = await newPhotoOf(gifFormat, gifOf(...before), { packet: NEW });
  expect(written.equals(gifOf(...after))).toBe(true);
  await expect(xmpIn(gifFormat, written)).resolves.toBe(NEW);
});

test.each([
  ['shorter', NEW, OLD],
  ['longer', OLD, NEW],
])('XMP is replaced by a %s packet', async (_length, before, after) => {
  const photo = gifOf(LOOP, xmpExtension(before), ...FRAMES);
  const written = await newPhotoOf(gifFormat, photo, { packet: after });
  const expected = gifOf(LOOP, xmpExtension(after), ...FRAMES);
  expect(written.equals(expected)).toBe(true);
});

test.each([
  ['after the images', [LOOP, ...FRAMES, xmpExtension(OLD)]],
  ['between two images', [LOOP, DELAY, IMAGE, xmpExtension(OLD), DELAY, IMAGE]],
  ['ahead of what makes it repeat', [xmpExtension(OLD), LOOP, ...FRAMES]],
])('XMP %s is found, and moves to the start', async (_place, blocks) => {
  const photo = gifOf(...blocks);
  await expect(xmpIn(gifFormat, photo)).resolves.toBe(OLD);
  const written = await newPhotoOf(gifFormat, photo, { packet: NEW });
  const expected = gifOf(LOOP, xmpExtension(NEW), ...FRAMES);
  expect(written.equals(expected)).toBe(true);
});

test('a GIF87a becomes a GIF89a to hold XMP', async () => {
  const photo = Buffer.concat([gifHeader('GIF87a'), IMAGE, GIF_TRAILER]);
  const written = await newPhotoOf(gifFormat, photo, { packet: NEW });
  const expected = gifOf(xmpExtension(NEW), IMAGE);
  expect(written.equals(expected)).toBe(true);
  expect((await newPhotoOf(gifFormat, photo, {})).equals(photo)).toBe(true);
});

test('a GIF with no table of colours for all its images is written too', async () => {
  const header = Buffer.from('GIF89a\u0001\0\u0001\0\0\0\0');
  const photo = Buffer.concat([header, IMAGE, GIF_TRAILER]);
  const written = await newPhotoOf(gifFormat, photo, { packet: NEW });
  const expected = Buffer.concat([header, xmpExtension(NEW), IMAGE, GIF_TRAILER]);
  expect(written.equals(expected)).toBe(true);
});

test('a reader that doesn’t know XMP jumps through it to the next block', async () => {
  const written = await newPhotoOf(gifFormat, gifOf(IMAGE), { packet: NEW });
  let position = gifHeader().length + 2;
  for (let length = written[position]; length; length = written[position]) {
    position += 1 + length;
  }
  const expected = Buffer.concat([IMAGE, GIF_TRAILER]);
  expect(written.subarray(position + 1).equals(expected)).toBe(true);
});

test('bytes after the end of the GIF are kept', async () => {
  const rest = Buffer.from('more than the GIF');
  const photo = Buffer.concat([gifOf(IMAGE), rest]);
  const written = await newPhotoOf(gifFormat, photo, { packet: NEW });
  const expected = Buffer.concat([gifOf(xmpExtension(NEW), IMAGE), rest]);
  expect(written.equals(expected)).toBe(true);
});

test('a GIF with no XMP and nothing to write stays as it is', async () => {
  const photo = gifOf(LOOP, ...FRAMES);
  await expect(xmpIn(gifFormat, photo)).resolves.toBeNull();
  expect((await newPhotoOf(gifFormat, photo, {})).equals(photo)).toBe(true);
});

test('a large GIF is read 64 KB at a time, and no further than its XMP', async () => {
  // 1 MB of pixels, in 4,113 sub-blocks.
  const frames = [gifImage(512 * 1024), gifImage(512 * 1024)];
  const tagged = gifOf(LOOP, xmpExtension(OLD), ...frames);
  await expect(readsForXmp(gifFormat, gifOf(LOOP, ...frames))).resolves.toBe(17);
  await expect(readsForXmp(gifFormat, tagged)).resolves.toBe(1);
});

const XMP_IN_SUB_BLOCKS = applicationExtension('XMP DataXMP', Buffer.from(OLD));

test.each([
  ['isn’t a GIF', Buffer.from('\u0089PNG, not a GIF', 'latin1')],
  ['is empty', Buffer.alloc(0)],
  ['is cut short in its colours', gifHeader().subarray(0, 15)],
  ['is cut short in an image', gifOf(IMAGE).subarray(0, 400)],
  ['is cut short in an image’s header', gifOf(IMAGE).subarray(0, 24)],
  ['has no trailer', Buffer.concat([gifHeader(), IMAGE])],
  ['has an unknown block', gifOf(Buffer.from([0]), IMAGE)],
  ['has two XMP packets', gifOf(xmpExtension(OLD), IMAGE, xmpExtension(NEW))],
  ['has XMP in sub-blocks', gifOf(XMP_IN_SUB_BLOCKS, IMAGE)],
])('a file that %s is refused', async (_problem, photo) => {
  // Its XMP is always read before a new photo is planned, and either may refuse it.
  const readAndPlan = async () => {
    await xmpIn(gifFormat, photo);
    await newPhotoOf(gifFormat, photo, { packet: NEW });
  };
  await expect(readAndPlan()).rejects.toThrow('GIF');
});

test('a packet with a zero byte, which would end it early, is refused', async () => {
  const packet = packetWith("xmp:Label='a\0b'");
  await expect(newPhotoOf(gifFormat, gifOf(IMAGE), { packet })).rejects.toThrow('zero byte');
});
