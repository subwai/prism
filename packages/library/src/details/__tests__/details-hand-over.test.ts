import { type DetailsHandOver, THUMBNAILS_CARRIED_TOGETHER } from '#details/details-hand-over';
import { DetailsReader } from '#details/details-reader';
import { createShareCheck, Share } from '#disk/share/share';
import { Scheduler } from '#scheduler/scheduler';
import type { Catalog, CatalogWrite, PhotoFile, UnreadPhoto } from '@prism/catalog';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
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

function adoptedCatalog(total: number, fillChar: string) {
  const photos = Array.from({ length: total }, (_unused, index) =>
    unread(`photo-${index}.jpg`, index + 1),
  );
  const adopted = photos.map(({ id }, index) => ({
    id,
    thumbnailKey: String(index).padStart(64, fillChar),
  }));
  const settled = new Set<string>();
  return {
    call(method: string, ...args: unknown[]) {
      switch (method) {
        case 'photosToRead': {
          const limit = args[0] as number;
          return Promise.resolve(photos.filter(({ id }) => !settled.has(id)).slice(0, limit));
        }
        case 'adoptHandedOver': {
          const ids = new Set((args[0] as PhotoFile[]).map(({ id }) => id));
          const matching = adopted.filter(({ id }) => ids.has(id));
          for (const { id } of matching) {
            settled.add(id);
          }
          return Promise.resolve({ adopted: matching, leftThumbnails: [] });
        }
        default: {
          return Promise.resolve(0);
        }
      }
    },
    write: () => 0,
  } as unknown as Catalog;
}

test('carrying adopted thumbnails stays within the concurrency cap', async () => {
  const controller = new AbortController();
  onTestFinished(() => controller.abort());
  const total = THUMBNAILS_CARRIED_TOGETHER * 5;
  const catalog = adoptedCatalog(total, '0');

  let inFlight = 0;
  let maxInFlight = 0;
  let carriedCount = 0;
  const pending: PromiseWithResolvers<null>[] = [];
  const reader = new DetailsReader({
    carryThumbnail: async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const gate = Promise.withResolvers<null>();
      pending.push(gate);
      try {
        await gate.promise;
        carriedCount += 1;
      } finally {
        inFlight -= 1;
      }
    },
    catalog,
    root: '/nowhere',
    scheduler: new Scheduler(controller.signal),
    share: new Share(() => Promise.resolve({ state: 'online' })),
    signal: controller.signal,
  });

  reader.start();
  const idle = reader.whenIdle();
  for (let released = 0; released < total;) {
    await setImmediate();
    expect(inFlight).toBeLessThanOrEqual(THUMBNAILS_CARRIED_TOGETHER);
    const next = pending.shift();
    if (next) {
      next.resolve(null);
      released += 1;
    }
  }
  await idle;

  expect(carriedCount).toBe(total);
  expect(maxInFlight).toBe(THUMBNAILS_CARRIED_TOGETHER);
});

test('aborting stops remaining adopted thumbnail carries promptly', async () => {
  const controller = new AbortController();
  const total = THUMBNAILS_CARRIED_TOGETHER * 4;
  const catalog = adoptedCatalog(total, 'a');

  let started = 0;
  const gates: PromiseWithResolvers<null>[] = [];
  const reader = new DetailsReader({
    carryThumbnail: async () => {
      started += 1;
      const gate = Promise.withResolvers<null>();
      gates.push(gate);
      await gate.promise;
    },
    catalog,
    root: '/nowhere',
    scheduler: new Scheduler(controller.signal),
    share: new Share(() => Promise.resolve({ state: 'online' })),
    signal: controller.signal,
  });

  reader.start();
  await expect.poll(() => started).toBe(THUMBNAILS_CARRIED_TOGETHER);
  controller.abort();
  await reader.whenIdle();
  for (const gate of gates) {
    gate.resolve(null);
  }
  await setImmediate();
  expect(started).toBe(THUMBNAILS_CARRIED_TOGETHER);
});

test('custom handOver overrides adopt and reclaim without calling default catalog hand-over methods', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'details-hand-over-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  await writeFile(path.join(root, 'fresh.jpg'), 'fresh');

  const controller = new AbortController();
  onTestFinished(() => controller.abort());
  const photos = [unread('handed.jpg', 1), unread('fresh.jpg', 2)];
  const settled = new Set<string>();
  const catalogCalls: string[] = [];
  let carryCalls = 0;
  let detailsWritten = 0;
  const reclaimed = Promise.withResolvers<null>();
  const adoptedByCustom: string[] = [];

  const handOver: DetailsHandOver = {
    adopt(files) {
      const ids = files.filter(({ id }) => id === 'handed.jpg').map(({ id }) => id);
      for (const id of ids) {
        settled.add(id);
        adoptedByCustom.push(id);
      }
      return Promise.resolve(ids);
    },
    reclaim() {
      reclaimed.resolve(null);
      return Promise.resolve();
    },
  };

  const catalog = {
    call(method: string, ...args: unknown[]) {
      catalogCalls.push(method);
      if (method === 'photosToRead') {
        return Promise.resolve(photos.filter(({ id }) => !settled.has(id)));
      }
      if (method === 'reuseDetails') {
        return Promise.resolve((args[0] as PhotoFile[]).map(({ id }) => id));
      }
      return Promise.resolve(0);
    },
    write(write: CatalogWrite) {
      for (const id of idsSettledBy(write)) {
        settled.add(id);
      }
      return 0;
    },
  } as unknown as Catalog;

  const reader = new DetailsReader({
    carryThumbnail: () => {
      carryCalls += 1;
      return Promise.resolve();
    },
    catalog,
    handOver,
    onDetailsWritten: () => {
      detailsWritten += 1;
    },
    root,
    scheduler: new Scheduler(controller.signal),
    share: new Share(createShareCheck(root)),
    signal: controller.signal,
  });

  reader.start();
  await reader.whenIdle();
  await reclaimed.promise;

  expect(adoptedByCustom).toEqual(['handed.jpg']);
  expect(catalogCalls).not.toContain('adoptHandedOver');
  expect(catalogCalls).not.toContain('pruneHandOvers');
  expect(carryCalls).toBe(0);
  // 1 for custom adopt + 1 for storing fresh.jpg.
  expect(detailsWritten).toBe(2);
});
