import { DetailsReader } from '#details/details-reader';
import { createShareCheck, Share } from '#disk/share/share';
import { ShareOfflineError } from '#disk/share/share-offline-error';
import { Scheduler } from '#scheduler/scheduler';
import type { Catalog, CatalogWrite, PhotoFile, UnreadPhoto } from '@prism/catalog';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

function unread(id: string, entry = 1): UnreadPhoto {
  return { entry, id, inode: null, modifiedMs: 1000, size: 50 };
}

function idsSettledBy(write: CatalogWrite): string[] {
  switch (write.kind) {
    case 'storeDetails': {
      return write.details.map(({ id }) => id);
    }
    case 'markUnreadable': {
      return write.files.map(({ id }) => id);
    }
    default: {
      return [];
    }
  }
}

async function library() {
  const root = await mkdtemp(path.join(tmpdir(), 'details-reader-lifecycle-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  return root;
}

test('whenIdle waits for initial drain, subsequent wakes, mid-pass wakes, and unblocks on abort', async () => {
  const root = await library();
  await writeFile(path.join(root, 'first.jpg'), 'first');
  await writeFile(path.join(root, 'second.jpg'), 'second');
  await writeFile(path.join(root, 'third.jpg'), 'third');

  const controller = new AbortController();
  onTestFinished(() => controller.abort());
  const queue: UnreadPhoto[] = [unread('first.jpg', 1)];
  const stored: string[] = [];
  const catalog = {
    call(method: string, ...args: unknown[]) {
      switch (method) {
        case 'photosToRead': {
          const limit = args[0] as number;
          return Promise.resolve(queue.filter(({ id }) => !stored.includes(id)).slice(0, limit));
        }
        case 'adoptHandedOver': {
          return Promise.resolve({ adopted: [], leftThumbnails: [] });
        }
        case 'reuseDetails': {
          return Promise.resolve((args[0] as PhotoFile[]).map(({ id }) => id));
        }
        default: {
          return Promise.resolve(0);
        }
      }
    },
    write(write: CatalogWrite) {
      if (write.kind === 'storeDetails') {
        stored.push(...write.details.map(({ id }) => id));
      }
      return 0;
    },
  } as unknown as Catalog;

  const reader = new DetailsReader({
    carryThumbnail: () => Promise.resolve(),
    catalog,
    root,
    scheduler: new Scheduler(controller.signal),
    share: new Share(createShareCheck(root)),
    signal: controller.signal,
  });

  // Before start(), whenIdle() resolves immediately.
  await reader.whenIdle();

  // After start(), whenIdle() waits for the first photo to be stored.
  reader.start();
  await reader.whenIdle();
  expect(stored).toEqual(['first.jpg']);

  // Waking after idle makes whenIdle() wait until newly added photos drain.
  queue.push(unread('second.jpg', 2));
  reader.wake();
  const secondIdle = reader.whenIdle();
  // Waking again mid-pass with another photo keeps whenIdle() waiting until it drains too.
  queue.push(unread('third.jpg', 3));
  reader.wake();
  await secondIdle;
  expect(stored).toEqual(['first.jpg', 'second.jpg', 'third.jpg']);

  // Aborting resolves whenIdle() even if the reader is blocked on a slow scheduler job.
  const stuck = Promise.withResolvers<null>();
  const scheduler = new Scheduler(controller.signal);
  scheduler
    .run(
      'thumbnail',
      'blocker',
      () => 'visible',
      () => stuck.promise,
    )
    .catch(() => null);
  const blockedReader = new DetailsReader({
    carryThumbnail: () => Promise.resolve(),
    catalog: {
      call(method: string) {
        if (method === 'photosToRead') {
          return Promise.resolve([unread('first.jpg', 1)]);
        }
        if (method === 'adoptHandedOver') {
          return Promise.resolve({ adopted: [], leftThumbnails: [] });
        }
        if (method === 'reuseDetails') {
          return Promise.resolve(['first.jpg']);
        }
        return Promise.resolve(0);
      },
      write: () => 0,
    } as unknown as Catalog,
    root,
    scheduler,
    share: new Share(createShareCheck(root)),
    signal: controller.signal,
  });
  blockedReader.start();
  const waitingForIdle = blockedReader.whenIdle();
  controller.abort();
  await waitingForIdle;
  stuck.resolve(null);
});

test('onDetailsWritten fires for storeDetails, markUnreadable, reuseDetails, and adopt, but not skip', async () => {
  const root = await library();
  await writeFile(path.join(root, 'readable.jpg'), 'readable');

  const controller = new AbortController();
  onTestFinished(() => controller.abort());
  const photos = [
    unread('adopted.jpg', 1),
    unread('reused.jpg', 2),
    unread('readable.jpg', 3),
    unread('missing.jpg', 4),
  ];
  const settled = new Set<string>();
  const catalog = {
    call(method: string, ...args: unknown[]) {
      switch (method) {
        case 'photosToRead': {
          return Promise.resolve(photos.filter(({ id }) => !settled.has(id)));
        }
        case 'adoptHandedOver': {
          const files = args[0] as PhotoFile[];
          const adopted = files
            .filter(({ id }) => id === 'adopted.jpg')
            .map(({ id }) => ({ id, thumbnailKey: null }));
          for (const { id } of adopted) {
            settled.add(id);
          }
          return Promise.resolve({ adopted, leftThumbnails: [] });
        }
        case 'reuseDetails': {
          const files = args[0] as PhotoFile[];
          const toRead = files.filter(({ id }) => id !== 'reused.jpg').map(({ id }) => id);
          for (const { id } of files) {
            if (id === 'reused.jpg') {
              settled.add(id);
            }
          }
          return Promise.resolve(toRead);
        }
        default: {
          return Promise.resolve(0);
        }
      }
    },
    write(write: CatalogWrite) {
      for (const id of idsSettledBy(write)) {
        settled.add(id);
      }
      return 0;
    },
  } as unknown as Catalog;

  let writesNotified = 0;
  const reader = new DetailsReader({
    carryThumbnail: () => Promise.resolve(),
    catalog,
    onDetailsWritten: () => {
      writesNotified += 1;
    },
    root,
    scheduler: new Scheduler(controller.signal),
    share: new Share(createShareCheck(root)),
    signal: controller.signal,
  });
  reader.start();
  await reader.whenIdle();

  // 1 for adopt, 1 for reuseDetails, 1 for storeDetails (readable.jpg), 1 for markUnreadable (missing.jpg).
  expect(writesNotified).toBe(4);

  // Offline / skipped failures do not trigger onDetailsWritten.
  let offlineWritesNotified = 0;
  const skipped: number[] = [];
  const offlineCatalog = {
    call(method: string, ...args: unknown[]) {
      if (method === 'photosToRead') {
        return Promise.resolve(skipped.length === 0 ? [unread('offline.jpg', 9)] : []);
      }
      if (method === 'adoptHandedOver') {
        return Promise.resolve({ adopted: [], leftThumbnails: [] });
      }
      if (method === 'reuseDetails') {
        return Promise.resolve(['offline.jpg']);
      }
      if (method === 'skip') {
        skipped.push(...(args[0] as number[]));
      }
      return Promise.resolve(0);
    },
    write: () => 0,
  } as unknown as Catalog;
  const offlineReader = new DetailsReader({
    carryThumbnail: () => Promise.resolve(),
    catalog: offlineCatalog,
    onDetailsWritten: () => {
      offlineWritesNotified += 1;
    },
    root,
    scheduler: new Scheduler(controller.signal, () => Promise.resolve(false)),
    share: new Share(() => Promise.resolve({ state: 'offline' })),
    signal: controller.signal,
  });
  offlineReader.start();
  await offlineReader.whenIdle();
  expect(skipped).toEqual([9]);
  expect(offlineWritesNotified).toBe(0);
});

test('EBUSY and ShareOfflineError skip the photo instead of marking it unreadable', async () => {
  const controller = new AbortController();
  onTestFinished(() => controller.abort());
  const photos = [unread('busy.jpg', 1), unread('offline.jpg', 2)];
  const skipped: number[] = [];
  const written: CatalogWrite[] = [];
  const catalog = {
    call(method: string, ...args: unknown[]) {
      if (method === 'photosToRead') {
        return Promise.resolve(photos.filter(({ entry }) => !skipped.includes(entry)));
      }
      if (method === 'adoptHandedOver') {
        return Promise.resolve({ adopted: [], leftThumbnails: [] });
      }
      if (method === 'reuseDetails') {
        return Promise.resolve((args[0] as PhotoFile[]).map(({ id }) => id));
      }
      if (method === 'skip') {
        skipped.push(...(args[0] as number[]));
      }
      return Promise.resolve(0);
    },
    write(write: CatalogWrite) {
      written.push(write);
      return 0;
    },
  } as unknown as Catalog;

  const scheduler = {
    run(_kind: string, key: string) {
      if (key === 'busy.jpg') {
        return Promise.reject(Object.assign(new Error('busy'), { code: 'EBUSY' }));
      }
      return Promise.reject(new ShareOfflineError());
    },
  } as unknown as Scheduler;

  const reader = new DetailsReader({
    carryThumbnail: () => Promise.resolve(),
    catalog,
    root: '/nowhere',
    scheduler,
    share: new Share(() => Promise.resolve({ state: 'online' })),
    signal: controller.signal,
  });

  reader.start();
  await reader.whenIdle();

  expect(skipped.toSorted()).toEqual([1, 2]);
  expect(written).toEqual([]);
});
