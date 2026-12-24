import { canHoldTags, readTags, TagsError, writeTags } from '#index';
import { packetWith } from '../photos/__tests__/photo-changes.ts';
import { pngOf, xmpChunk } from '../photos/__tests__/png-files.ts';
import { bytesOf, copyOfFixture, fileOf } from './files.ts';
import { chmod, link, readdir, readlink, stat, symlink, utimes } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from 'vitest';

// The three functions other programs use. What they write in each kind of file is tested beside
// the code that writes it.

const COUNTS = { countedAt: new Date('2026-12-05T14:03:00Z'), likeCount: 340 };

/** A PNG that has a rating and the keywords "beach" and "Sea". */
async function taggedPhoto(): Promise<string> {
  const xmp = xmpChunk(packetWith("xmp:Rating='2'"));
  const photo = await fileOf('photo.png', pngOf([xmp]));
  await writeTags(photo, { keywords: ['beach', 'Sea'] });
  return photo;
}

test.each(['photo.jpg', 'clip.mp4', 'clip.webm'])('%s is tagged and read back', async (name) => {
  const file = await copyOfFixture(name);
  await writeTags(file, { keywords: ['beach', '海辺'], rating: 4, siteCounts: COUNTS });
  await expect(readTags(file)).resolves.toMatchObject({
    keywords: ['beach', '海辺'],
    rating: 4,
    siteCounts: COUNTS,
  });
  await writeTags(file, { keywords: [], rating: null, siteCounts: null });
  await expect(readTags(file)).resolves.toEqual({ isRatedBySite: false, keywords: [] });
  await expect(readdir(path.dirname(file))).resolves.toEqual([name]);
});

test('photos and videos can hold tags, and other files can’t', async () => {
  expect(['a.JPG', 'a.heic', 'a.gif', 'a.mov', 'a.mkv'].every((file) => canHoldTags(file))).toBe(
    true,
  );
  expect(['a.nef', 'a.txt', 'a'].some((file) => canHoldTags(file))).toBe(false);
  await expect(readTags('a.txt')).rejects.toThrow(TagsError);
  await expect(writeTags('a.txt', { rating: 3 })).rejects.toThrow(/\.txt/u);
});

test('keywords are added and taken out one by one, whatever their case', async () => {
  const photo = await taggedPhoto();
  await writeTags(photo, { addKeywords: ['sun', 'BEACH'], removeKeywords: ['sea', 'snow'] });
  await expect(readTags(photo)).resolves.toMatchObject({ keywords: ['beach', 'sun'], rating: 2 });
  await writeTags(photo, { addKeywords: ['c'], keywords: ['a', 'b'], removeKeywords: ['a'] });
  await expect(readTags(photo)).resolves.toMatchObject({ keywords: ['b', 'c'] });
});

test.each(['png', 'jpeg'])('a write that changes nothing leaves a %s alone', async (format) => {
  const photo = format === 'png' ? await taggedPhoto() : await copyOfFixture('photo.jpg');
  await writeTags(photo, { keywords: ['beach', 'Sea'], rating: 2 });
  const before = await stat(photo);
  await writeTags(photo, {});
  await writeTags(photo, { addKeywords: ['BEACH'], removeKeywords: ['snow'] });
  await writeTags(photo, { keywords: ['beach', 'Sea'], rating: 2 });
  const { ino, mtimeMs } = await stat(photo);
  expect({ ino, mtimeMs }).toEqual({ ino: before.ino, mtimeMs: before.mtimeMs });
});

test('a JPEG with room for a rating keeps its file and its length', async () => {
  const photo = await copyOfFixture('photo.jpg');
  await writeTags(photo, { keywords: ['beach'] });
  // Another name for the same file, which only a change in place shows up under.
  const other = path.join(path.dirname(photo), 'other.jpg');
  await link(photo, other);
  await writeTags(photo, { rating: 5 });
  await expect(readTags(other)).resolves.toMatchObject({ keywords: ['beach'], rating: 5 });
});

test('the new photo’s modified time is after the old one’s, even if that is in the future', async () => {
  const photo = await taggedPhoto();
  const future = new Date('2090-01-01T00:00:00Z');
  await utimes(photo, future, future);
  await writeTags(photo, { rating: 5 });
  expect((await stat(photo)).mtimeMs).toBeGreaterThan(future.getTime());
});

test('a photo that is refused is left as it was, with nothing beside it', async () => {
  const photo = await fileOf('photo.png', Buffer.from('not a photo'));
  await expect(writeTags(photo, { rating: 5 })).rejects.toThrow(TagsError);
  expect((await bytesOf(photo)).toString()).toBe('not a photo');
  await expect(readdir(path.dirname(photo))).resolves.toEqual(['photo.png']);
});

test('a write-protected photo is refused, as a video is', async () => {
  const photo = await taggedPhoto();
  await chmod(photo, 0o444);
  const code = /EACCES|EPERM/u;
  await expect(writeTags(photo, { rating: 5 })).rejects.toThrow(code);
  await expect(readTags(photo)).resolves.toMatchObject({ rating: 2 });
  await chmod(photo, 0o644);
});

// Windows lets only an administrator make links.
test.skipIf(process.platform === 'win32')('a link still points to the photo it did', async () => {
  const photo = await taggedPhoto();
  const shortcut = path.join(path.dirname(photo), 'link.png');
  await symlink(photo, shortcut);
  await writeTags(shortcut, { rating: 5 });
  await expect(readlink(shortcut)).resolves.toBe(photo);
  await expect(readTags(photo)).resolves.toMatchObject({ rating: 5 });
});
