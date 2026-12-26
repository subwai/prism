import {
  createFakeDetailsReader,
  makeTempLibrary,
  unread,
} from '#details/__tests__/fake-details-reader';
import { type DetailsHandOver, THUMBNAILS_CARRIED_TOGETHER } from '#details/details-hand-over';
import { Share } from '#disk/share/share';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { expect, test, vi } from 'vitest';

function adoptedFixture(total: number, fillChar: string) {
  const photos = Array.from({ length: total }, (_unused, index) =>
    unread(`photo-${index}.jpg`, index + 1),
  );
  const handedOver = photos.map(({ id }, index) => ({
    id,
    thumbnailKey: String(index).padStart(64, fillChar),
  }));
  return { handedOver, photos };
}

test('carrying adopted thumbnails stays within the concurrency cap', async () => {
  const total = THUMBNAILS_CARRIED_TOGETHER * 5;
  let inFlight = 0;
  let maxInFlight = 0;
  let carriedCount = 0;
  const pending: PromiseWithResolvers<null>[] = [];

  const { reader } = createFakeDetailsReader({
    ...adoptedFixture(total, '0'),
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
    share: new Share(() => Promise.resolve({ state: 'online' })),
  });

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
  let started = 0;
  const gates: PromiseWithResolvers<null>[] = [];

  const { controller, reader } = createFakeDetailsReader({
    ...adoptedFixture(THUMBNAILS_CARRIED_TOGETHER * 4, 'a'),
    carryThumbnail: async () => {
      started += 1;
      const gate = Promise.withResolvers<null>();
      gates.push(gate);
      await gate.promise;
    },
    share: new Share(() => Promise.resolve({ state: 'online' })),
  });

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
  const root = await makeTempLibrary('details-hand-over-');
  await writeFile(path.join(root, 'fresh.jpg'), 'fresh');

  const reclaimed = Promise.withResolvers<null>();
  const adoptedByCustom: string[] = [];
  const carryThumbnail = vi.fn(() => Promise.resolve());
  const onDetailsWritten = vi.fn();
  let settleCustom: ((ids: readonly string[]) => void) | null = null;

  const handOver: DetailsHandOver = {
    adopt(files) {
      const ids = files.filter(({ id }) => id === 'handed.jpg').map(({ id }) => id);
      settleCustom?.(ids);
      adoptedByCustom.push(...ids);
      return Promise.resolve(ids);
    },
    reclaim() {
      reclaimed.resolve(null);
      return Promise.resolve();
    },
  };

  const { catalogCalls, reader, settle } = createFakeDetailsReader({
    autoStart: false,
    carryThumbnail,
    handOver,
    onDetailsWritten,
    photos: [unread('handed.jpg', 1), unread('fresh.jpg', 2)],
    root,
  });
  settleCustom = settle;

  reader.start();
  await reader.whenIdle();
  await reclaimed.promise;

  expect(adoptedByCustom).toEqual(['handed.jpg']);
  expect(catalogCalls).not.toContain('adoptHandedOver');
  expect(catalogCalls).not.toContain('pruneHandOvers');
  expect(carryThumbnail).not.toHaveBeenCalled();
  // 1 for custom adopt + 1 for storing fresh.jpg.
  expect(onDetailsWritten).toHaveBeenCalledTimes(2);
});
