import {
  createFakeDetailsReader,
  idsSettledBy,
  makeTempLibrary,
  unread,
} from '#details/__tests__/fake-details-reader';
import { Share } from '#disk/share/share';
import { ShareOfflineError } from '#disk/share/share-offline-error';
import { Scheduler } from '#scheduler/scheduler';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, vi } from 'vitest';

test('whenIdle waits for initial drain, subsequent wakes, mid-pass wakes, and unblocks on abort', async () => {
  const root = await makeTempLibrary('details-reader-lifecycle-');
  await Promise.all(
    ['first.jpg', 'second.jpg', 'third.jpg'].map((name) => writeFile(path.join(root, name), name)),
  );

  const { photos, reader, written } = createFakeDetailsReader({
    autoStart: false,
    photos: [unread('first.jpg', 1)],
    root,
  });
  const storedIds = () =>
    written.flatMap((write) => (write.kind === 'storeDetails' ? idsSettledBy(write) : []));

  // Before start(), whenIdle() resolves immediately.
  await reader.whenIdle();

  // After start(), whenIdle() waits for the first photo to be stored.
  reader.start();
  await reader.whenIdle();
  expect(storedIds()).toEqual(['first.jpg']);

  // Waking after idle, then waking again mid-pass, keeps whenIdle() waiting until both drain.
  photos.push(unread('second.jpg', 2));
  reader.wake();
  const secondIdle = reader.whenIdle();
  photos.push(unread('third.jpg', 3));
  reader.wake();
  await secondIdle;
  expect(storedIds().toSorted()).toEqual(['first.jpg', 'second.jpg', 'third.jpg']);

  // Aborting resolves whenIdle() even if the reader is blocked on a slow scheduler job.
  const stuck = Promise.withResolvers<null>();
  const blocked = createFakeDetailsReader({
    autoStart: false,
    photos: [unread('first.jpg')],
    root,
  });
  blocked.scheduler
    .run(
      'thumbnail',
      'blocker',
      () => 'visible',
      () => stuck.promise,
    )
    .catch(() => null);
  blocked.reader.start();
  const waitingForIdle = blocked.reader.whenIdle();
  blocked.controller.abort();
  await waitingForIdle;
  stuck.resolve(null);
});

test('onDetailsWritten fires for storeDetails, markUnreadable, reuseDetails, and adopt, but not skip', async () => {
  const root = await makeTempLibrary('details-reader-lifecycle-');
  await writeFile(path.join(root, 'readable.jpg'), 'readable');

  const onDetailsWritten = vi.fn();
  const { reader } = createFakeDetailsReader({
    handedOver: [{ id: 'adopted.jpg', thumbnailKey: null }],
    onDetailsWritten,
    photos: [
      unread('adopted.jpg', 1),
      unread('reused.jpg', 2),
      unread('readable.jpg', 3),
      unread('missing.jpg', 4),
    ],
    reusedIds: ['reused.jpg'],
    root,
  });
  await reader.whenIdle();
  // 1 adopt + 1 reuseDetails + 1 storeDetails (readable.jpg) + 1 markUnreadable (missing.jpg).
  expect(onDetailsWritten).toHaveBeenCalledTimes(4);

  // Offline / skipped failures do not trigger onDetailsWritten.
  const onOfflineWrite = vi.fn();
  const offlineController = new AbortController();
  const offline = createFakeDetailsReader({
    onDetailsWritten: onOfflineWrite,
    photos: [unread('offline.jpg', 9)],
    root,
    scheduler: new Scheduler(offlineController.signal, () => Promise.resolve(false)),
    share: new Share(() => Promise.resolve({ state: 'offline' })),
  });
  await offline.reader.whenIdle();
  expect(offline.skipped.flat()).toEqual([9]);
  expect(onOfflineWrite).not.toHaveBeenCalled();
});

test('EBUSY and ShareOfflineError skip the photo instead of marking it unreadable', async () => {
  const scheduler = {
    run(_kind: string, key: string) {
      return Promise.reject(
        key === 'busy.jpg'
          ? Object.assign(new Error('busy'), { code: 'EBUSY' })
          : new ShareOfflineError(),
      );
    },
  } as unknown as Scheduler;

  const { reader, skipped, written } = createFakeDetailsReader({
    photos: [unread('busy.jpg', 1), unread('offline.jpg', 2)],
    scheduler,
    share: new Share(() => Promise.resolve({ state: 'online' })),
  });
  await reader.whenIdle();

  expect(skipped.flat().toSorted()).toEqual([1, 2]);
  expect(written).toEqual([]);
});
