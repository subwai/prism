import {
  createFakeDetailsReader,
  idsSettledBy,
  makeTempLibrary,
  unread,
} from '#details/__tests__/fake-details-reader';
import { closeExifTool, writeVideoRating } from '@prism/media';
import { execFileSync } from 'node:child_process';
import { copyFile, open, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterAll, expect, onTestFinished, test } from 'vitest';

afterAll(() => closeExifTool());

test("a video's details are the rating it keeps in its file", async () => {
  const root = await makeTempLibrary();
  const file = path.join(root, 'clip.mp4');
  await copyFile(createRequire(import.meta.url).resolve('@prism/test-media/clip.mp4'), file);
  await writeVideoRating(file, 4);
  const { size, mtimeMs } = await stat(file);
  const { reader, written } = createFakeDetailsReader({
    photos: [{ ...unread('clip.mp4'), modifiedMs: mtimeMs, size }],
    root,
  });
  await reader.whenIdle();
  const stored = written.flatMap((write) => (write.kind === 'storeDetails' ? write.details : []));
  expect(stored).toEqual([expect.objectContaining({ exif: { rating: 4 }, id: 'clip.mp4' })]);
});

// Windows keeps its named pipes apart from the file system.
test.skipIf(process.platform === 'win32')('a photo slow to read holds up only itself', async () => {
  const root = await makeTempLibrary();
  // A named pipe, which no read gets past until something writes to it, as a share's stalled file.
  const slow = path.join(root, 'slow.jpg');
  execFileSync('mkfifo', [slow]);
  // Opening the pipe to read and write, then closing it, lets its read through. That open never
  // waits, so it is also done however the test ends, leaving no read waiting on the pipe.
  const letThrough = async () => {
    await (await open(slow, 'r+')).close();
  };
  onTestFinished(letThrough);
  await writeFile(path.join(root, 'a.jpg'), 'not a photo');
  await writeFile(path.join(root, 'b.jpg'), 'not a photo');
  const { reader, written } = createFakeDetailsReader({
    photos: [unread('slow.jpg', 1), unread('a.jpg', 2), unread('b.jpg', 3)],
    root,
  });
  const settledIds = () => written.flatMap((write) => idsSettledBy(write));
  await expect
    .poll(settledIds, { timeout: 5000 })
    .toEqual(expect.arrayContaining(['a.jpg', 'b.jpg']));
  expect(settledIds()).not.toContain('slow.jpg');

  await letThrough();
  await reader.whenIdle();
  expect(settledIds().toSorted()).toEqual(['a.jpg', 'b.jpg', 'slow.jpg']);
});

test('a photo being read is not read again while the catalog still lists it', async () => {
  const root = await makeTempLibrary();
  const ids = Array.from({ length: 100 }, (_unused, index) => `${index}.jpg`);
  await Promise.all(ids.map((id) => writeFile(path.join(root, id), 'not a photo')));
  const { reader, written } = createFakeDetailsReader({
    photos: ids.map((id, index) => unread(id, index + 1)),
    root,
  });
  await reader.whenIdle();
  const stored = written.flatMap((write) => idsSettledBy(write));
  expect(stored.toSorted()).toEqual(ids.toSorted());
});
