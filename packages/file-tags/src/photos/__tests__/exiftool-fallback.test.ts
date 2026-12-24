import { readPhotoTagsWithFallback, TagsError, writeNewPhotoWithFallback } from '#index';
import { fileOf } from '../../__tests__/files.ts';
import { packetWith } from './photo-changes.ts';
import { pngOf, xmpChunk } from './png-files.ts';
import { access } from 'node:fs/promises';
import { expect, test } from 'vitest';

// When ExifTool is turned to. What it then writes is tested in `@prism/media`, which has it.

/** Stands in for an ExifTool that must not be needed, as no such program can be started. */
const exifTool = 'no-such-program';

test('a photo this package can read and write never needs ExifTool', async () => {
  const xmp = xmpChunk(packetWith("xmp:Rating='2'"));
  const photo = await fileOf('photo.png', pngOf([xmp]));
  await expect(readPhotoTagsWithFallback(photo, { exifTool })).resolves.toMatchObject({
    rating: 2,
  });
  const newFile = photo.replace('photo.png', 'new.png');
  await writeNewPhotoWithFallback({ changes: { rating: 5 }, exifTool, newFile, photo });
  await expect(readPhotoTagsWithFallback(newFile, { exifTool })).resolves.toMatchObject({
    rating: 5,
  });
});

test('a photo neither can read or write is refused for both reasons, with no new file', async () => {
  const photo = await fileOf('photo.png', Buffer.from('not a photo'));
  const newFile = `${photo}-new`;
  const written = writeNewPhotoWithFallback({ changes: { rating: 5 }, exifTool, newFile, photo });
  await expect(written).rejects.toThrow(TagsError);
  await expect(written).rejects.toThrow(/kind of photo.*ExifTool couldn’t.*ENOENT/u);
  await expect(access(newFile)).rejects.toThrow('ENOENT');
  await expect(readPhotoTagsWithFallback(photo, { exifTool })).rejects.toThrow(TagsError);
});

test('changes no photo can take, and other files, aren’t handed to ExifTool', async () => {
  const photo = await fileOf('photo.png', pngOf([]));
  const newFile = `${photo}-new`;
  const keywords = writeNewPhotoWithFallback({
    changes: { keywords: ['a\u0001b'] },
    exifTool,
    newFile,
    photo,
  });
  await expect(keywords).rejects.toThrow(/can’t keep\.$/u);
  await expect(readPhotoTagsWithFallback('photo.nef', { exifTool })).rejects.toThrow(/\.nef\.$/u);
});

test('an error that isn’t about the photo, such as a missing file, is passed on', async () => {
  const missing = readPhotoTagsWithFallback('/no/such/photo.png', { exifTool });
  await expect(missing).rejects.toMatchObject({ code: 'ENOENT' });
});
