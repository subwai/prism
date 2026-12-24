import { DetailsReader } from '#details/details-reader';
import { createShareCheck, Share } from '#disk/share/share';
import { Scheduler } from '#scheduler/scheduler';
import type { Catalog, CatalogWrite, UnreadPhoto } from '@prism/catalog';
import { closeExifTool, writeVideoRating } from '@prism/media';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdtemp, open, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, expect, onTestFinished, test } from 'vitest';

afterAll(() => closeExifTool());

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

function detailsReader(root: string, photos: UnreadPhoto[]) {
  const controller = new AbortController();
  onTestFinished(() => controller.abort());
  const written: CatalogWrite[] = [];
  const settled = new Set<number>();
  const allSettled = Promise.withResolvers<null>();
  const settle = (ids: string[]) => {
    for (const photo of photos.filter(({ id }) => ids.includes(id))) {
      settled.add(photo.entry);
      if (settled.size === photos.length) {
        allSettled.resolve(null);
      }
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
          return Promise.resolve({ adopted: [], leftThumbnails: [] });
        }
        case 'reuseDetails': {
          return Promise.resolve((args[0] as { id: string }[]).map(({ id }) => id));
        }
        case 'skip': {
          for (const entry of args[0] as number[]) {
            settled.add(entry);
            if (settled.size === photos.length) {
              allSettled.resolve(null);
            }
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
  const reader = new DetailsReader({
    carryThumbnail: () => Promise.resolve(),
    catalog,
    root,
    scheduler,
    share,
    signal: controller.signal,
  });
  reader.start();
  const done = async () => {
    await allSettled.promise;
    return { written };
  };
  return { done, written };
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
