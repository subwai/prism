import { DetailsReader } from '#details/details-reader';
import { createShareCheck, Share } from '#disk/share/share';
import { Scheduler } from '#scheduler/scheduler';
import type { AdoptedPhoto, Catalog, CatalogWrite, PhotoFile, UnreadPhoto } from '@prism/catalog';
import { closeExifTool, listedThumbnailKey, writeVideoRating } from '@prism/media';
import { execFileSync } from 'node:child_process';
import { getEventListeners } from 'node:events';
import { copyFile, mkdir, mkdtemp, open, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, expect, onTestFinished, test } from 'vitest';

afterAll(() => closeExifTool());

/** A photo the catalog wants read, listed at this size and time. */
function unread(id: string, entry = 1): UnreadPhoto {
  return { entry, id, inode: null, modifiedMs: 1000, size: 50 };
}

/** The IDs of the photos a write settles: their details stored, or marked unreadable. */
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

/**
 * A details reader of the library at `root`, over a catalog that lists `photos` as unread until
 * the reader stores them, marks them unreadable or skips them, and notes what it is sent.
 */
function detailsReader(
  root = '/nowhere',
  photos = [unread('a.jpg')],
  handedOver: AdoptedPhoto[] = [],
) {
  const controller = new AbortController();
  onTestFinished(() => controller.abort());
  const written: CatalogWrite[] = [];
  const carried: { from: string; to: string }[] = [];
  const skipped: number[][] = [];
  const settled = new Set<number>();
  let prunes = 0;
  const settle = (ids: string[]) => {
    for (const photo of photos.filter(({ id }) => ids.includes(id))) {
      settled.add(photo.entry);
    }
  };
  const catalog = {
    call(method: string, ...args: unknown[]) {
      switch (method) {
        case 'photosToRead': {
          const limit = args[0] as number;
          return Promise.resolve(photos.filter(({ entry }) => !settled.has(entry)).slice(0, limit));
        }
        case 'adoptHandedOver': {
          const ids = new Set((args[0] as PhotoFile[]).map(({ id }) => id));
          const adopted = handedOver.filter(({ id }) => ids.has(id));
          settle(adopted.map(({ id }) => id));
          return Promise.resolve({ adopted, leftThumbnails: [] });
        }
        case 'pruneHandOvers': {
          prunes += 1;
          return Promise.resolve(0);
        }
        case 'reuseDetails': {
          return Promise.resolve((args[0] as { id: string }[]).map(({ id }) => id));
        }
        case 'skip': {
          skipped.push(args[0] as number[]);
          for (const entry of args[0] as number[]) {
            settled.add(entry);
          }
          return Promise.resolve();
        }
        default: {
          return Promise.resolve();
        }
      }
    },
    write(write: CatalogWrite) {
      written.push(write);
      settle(idsSettledBy(write));
    },
  } as unknown as Catalog;
  const scheduler = new Scheduler(controller.signal);
  const share = new Share(createShareCheck(root));
  const carryThumbnail = (keys: { from: string; to: string }) => {
    carried.push(keys);
    return Promise.resolve();
  };
  const reader = new DetailsReader({
    carryThumbnail,
    catalog,
    root,
    scheduler,
    share,
    signal: controller.signal,
  });
  reader.start();
  /** Waits for every photo to be stored, marked unreadable or skipped. */
  const done = async () => {
    await expect.poll(() => settled.size, { timeout: 5000 }).toBe(photos.length);
    return { carried, skipped, written };
  };
  return { controller, done, prunes: () => prunes, reader, scheduler, written };
}

async function library() {
  const root = await mkdtemp(path.join(tmpdir(), 'details-reader-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  return root;
}

test("a video's details are the rating it keeps in its file", async () => {
  const root = await library();
  const file = path.join(root, 'clip.mp4');
  await copyFile(createRequire(import.meta.url).resolve('@prism/test-media/clip.mp4'), file);
  await writeVideoRating(file, 4);
  const { size, mtimeMs } = await stat(file);
  const { done } = detailsReader(root, [{ ...unread('clip.mp4'), modifiedMs: mtimeMs, size }]);
  const { written } = await done();
  const stored = written.flatMap((write) => (write.kind === 'storeDetails' ? write.details : []));
  expect(stored).toEqual([expect.objectContaining({ exif: { rating: 4 }, id: 'clip.mp4' })]);
});

test('photos a hand-over brought are not read, and their thumbnails take their keys here', async () => {
  const root = await library();
  const photos = [{ ...unread('a.jpg', 1), inode: '77' }, unread('gone.jpg', 2)];
  const handedOver = [{ id: 'a.jpg', thumbnailKey: 'f'.repeat(64) }];
  const { done, prunes } = detailsReader(root, photos, handedOver);
  const { carried, written } = await done();

  // Only the photo the hand-over did not bring is read; its file is gone.
  const marked = written.flatMap((write) => (write.kind === 'markUnreadable' ? write.files : []));
  expect(marked.map(({ id }) => id)).toEqual(['gone.jpg']);
  const listed = { file: path.join(root, 'a.jpg'), inode: '77', modifiedMs: 1000, size: 50 };
  expect(carried).toEqual([{ from: 'f'.repeat(64), to: listedThumbnailKey(listed, false) }]);

  // With nothing left to read, it drops hand-overs that went quiet.
  await expect.poll(prunes).toBeGreaterThan(0);
});

test('photos whose files cannot be read are kept as unreadable, at the file as listed', async () => {
  const root = await library();
  // Looked at, but not read, as a folder named like a photo.
  await mkdir(path.join(root, 'folder.jpg'));
  const { done } = detailsReader(root, [unread('gone.jpg', 1), unread('folder.jpg', 2)]);
  const { skipped, written } = await done();
  expect(skipped).toEqual([]);
  const marked = written.flatMap((write) => (write.kind === 'markUnreadable' ? write.files : []));
  expect(marked).toHaveLength(2);
  // At the size and time the catalog lists, which are what it stores them against.
  expect(marked).toContainEqual({ id: 'gone.jpg', modifiedMs: 1000, size: 50 });
  expect(marked).toContainEqual({ id: 'folder.jpg', modifiedMs: 1000, size: 50 });
});

test('a file changed since its folder was read is stored as listed, to be read again', async () => {
  const root = await library();
  // Listed at 50 bytes; it holds more now, as after an edit the folder's read did not see.
  await writeFile(path.join(root, 'a.jpg'), 'edited since its folder was read');
  const { done } = detailsReader(root, [unread('a.jpg')]);
  const { written } = await done();
  const stored = written.flatMap((write) => (write.kind === 'storeDetails' ? write.details : []));
  // The catalog stores details only against the size and time it lists. The next read of the
  // folder lists the new ones, which marks the details unread again; the catalog's own tests show
  // that ("a file read again after it changed drops its details and tags").
  expect(stored).toEqual([expect.objectContaining({ id: 'a.jpg', modifiedMs: 1000, size: 50 })]);
});

test('photos of a library whose folder cannot be reached are only skipped for now', async () => {
  const { done } = detailsReader(path.join(await library(), 'offline'));
  const { skipped, written } = await done();
  expect(written.some((write) => write.kind === 'markUnreadable')).toBe(false);
  expect(skipped).toEqual([[1]]);
});

// Windows keeps its named pipes apart from the file system.
test.skipIf(process.platform === 'win32')('a photo slow to read holds up only itself', async () => {
  const root = await library();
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
  const photos = [unread('slow.jpg', 1), unread('a.jpg', 2), unread('b.jpg', 3)];
  const { done, written } = detailsReader(root, photos);
  const settledIds = () => written.flatMap((write) => idsSettledBy(write));
  await expect
    .poll(settledIds, { timeout: 5000 })
    .toEqual(expect.arrayContaining(['a.jpg', 'b.jpg']));
  expect(settledIds()).not.toContain('slow.jpg');

  await letThrough();
  await done();
  expect(settledIds().toSorted()).toEqual(['a.jpg', 'b.jpg', 'slow.jpg']);
});

test('a photo being read is not read again while the catalog still lists it', async () => {
  const root = await library();
  const ids = Array.from({ length: 100 }, (_unused, index) => `${index}.jpg`);
  await Promise.all(ids.map((id) => writeFile(path.join(root, id), 'not a photo')));
  const { done } = detailsReader(
    root,
    ids.map((id, index) => unread(id, index + 1)),
  );
  const { written } = await done();
  const stored = written.flatMap((write) => idsSettledBy(write));
  expect(stored.toSorted()).toEqual(ids.toSorted());
});

test('waiting for thumbnails to make way leaves no listeners behind', async () => {
  const { controller, scheduler } = detailsReader();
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
  await delay(300);
  expect(getEventListeners(controller.signal, 'abort').length).toBeLessThanOrEqual(2);
  made.resolve(null);
});

test('waiting for more photos to read leaves no listeners behind', async () => {
  const { controller, reader } = detailsReader();
  for (let nudge = 0; nudge < 20; nudge += 1) {
    reader.wake();
    await delay(5);
  }
  expect(getEventListeners(controller.signal, 'abort').length).toBeLessThanOrEqual(2);
});
