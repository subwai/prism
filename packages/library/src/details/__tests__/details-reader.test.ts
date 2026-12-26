import {
  createFakeDetailsReader,
  makeTempLibrary,
  unread,
} from '#details/__tests__/fake-details-reader';
import { listedThumbnailKey } from '@prism/media';
import { getEventListeners } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { expect, test } from 'vitest';

test('photos a hand-over brought are not read, and their thumbnails take their keys here', async () => {
  const root = await makeTempLibrary();
  const { carried, pruned, prunes, reader, written } = createFakeDetailsReader({
    handedOver: [{ id: 'a.jpg', thumbnailKey: 'f'.repeat(64) }],
    photos: [{ ...unread('a.jpg', 1), inode: '77' }, unread('gone.jpg', 2)],
    root,
  });
  await reader.whenIdle();

  // Only the photo the hand-over did not bring is read; its file is gone.
  const marked = written.flatMap((write) => (write.kind === 'markUnreadable' ? write.files : []));
  expect(marked.map(({ id }) => id)).toEqual(['gone.jpg']);
  const listed = { file: path.join(root, 'a.jpg'), inode: '77', modifiedMs: 1000, size: 50 };
  expect(carried).toEqual([{ from: 'f'.repeat(64), to: listedThumbnailKey(listed, false) }]);

  // With nothing left to read, it drops hand-overs that went quiet.
  await pruned;
  expect(prunes()).toBeGreaterThan(0);
});

test('photos whose files cannot be read are kept as unreadable, at the file as listed', async () => {
  const root = await makeTempLibrary();
  // Looked at, but not read, as a folder named like a photo.
  await mkdir(path.join(root, 'folder.jpg'));
  const { reader, skipped, written } = createFakeDetailsReader({
    photos: [unread('gone.jpg', 1), unread('folder.jpg', 2)],
    root,
  });
  await reader.whenIdle();

  expect(skipped).toEqual([]);
  const marked = written.flatMap((write) => (write.kind === 'markUnreadable' ? write.files : []));
  expect(marked).toHaveLength(2);
  // At the size and time the catalog lists, which are what it stores them against.
  expect(marked).toContainEqual({ id: 'gone.jpg', modifiedMs: 1000, size: 50 });
  expect(marked).toContainEqual({ id: 'folder.jpg', modifiedMs: 1000, size: 50 });
});

test('a file changed since its folder was read is stored as listed, to be read again', async () => {
  const root = await makeTempLibrary();
  // Listed at 50 bytes; it holds more now, as after an edit the folder's read did not see.
  await writeFile(path.join(root, 'a.jpg'), 'edited since its folder was read');
  const { reader, written } = createFakeDetailsReader({ photos: [unread('a.jpg')], root });
  await reader.whenIdle();

  const stored = written.flatMap((write) => (write.kind === 'storeDetails' ? write.details : []));
  // The catalog stores details only against the size and time it lists. The next read of the
  // folder lists the new ones, which marks the details unread again; the catalog's own tests show
  // that ("a file read again after it changed drops its details and tags").
  expect(stored).toEqual([expect.objectContaining({ id: 'a.jpg', modifiedMs: 1000, size: 50 })]);
});

test('photos of a library whose folder cannot be reached are only skipped for now', async () => {
  const { reader, skipped, written } = createFakeDetailsReader({
    root: path.join(await makeTempLibrary(), 'offline'),
  });
  await reader.whenIdle();
  expect(written.some((write) => write.kind === 'markUnreadable')).toBe(false);
  expect(skipped).toEqual([[1]]);
});

test('waiting for thumbnails to make way leaves no listeners behind', async () => {
  const { controller, scheduler } = createFakeDetailsReader();
  // A thumbnail on show that takes its time, which background reads make way for.
  const made = Promise.withResolvers<null>();
  scheduler
    .run(
      'thumbnail',
      'on show',
      () => 'visible',
      () => made.promise,
    )
    .catch(() => null);
  for (let tick = 0; tick < 5; tick += 1) {
    scheduler.reschedule();
    await setImmediate();
  }
  expect(getEventListeners(controller.signal, 'abort').length).toBeLessThanOrEqual(2);
  made.resolve(null);
});

test('waiting for more photos to read leaves no listeners behind', async () => {
  const { controller, reader } = createFakeDetailsReader();
  for (let nudge = 0; nudge < 20; nudge += 1) {
    reader.wake();
    await setImmediate();
  }
  expect(getEventListeners(controller.signal, 'abort').length).toBeLessThanOrEqual(2);
});
