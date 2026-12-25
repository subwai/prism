import { AllThumbnailsPass } from '#library/thumbnails/all-thumbnails-pass';
import type { ThumbnailMaker, WantedThumbnail } from '#library/thumbnails/thumbnail-maker';
import type { NumberedCatalogEntry } from '@prism/catalog';
import { entryThumbnailKey, type PackedThumbnailStore } from '@prism/media';
import { expect, onTestFinished, test, vi } from 'vitest';

/** A pass over a catalog of photos, whose maker stores a thumbnail as soon as it is asked for. */
function openPass() {
  const closing = new AbortController();
  onTestFinished(() => closing.abort());
  const catalog: NumberedCatalogEntry[] = [];
  const stored = new Set<string>();
  const made: string[] = [];
  const make = vi.fn(({ entryId, key }: WantedThumbnail) => {
    if (entryId.startsWith('broken')) {
      return Promise.reject(new Error('Not a photo.'));
    }
    made.push(entryId);
    stored.add(key);
    return Promise.resolve(new Uint8Array());
  });
  const detailsRead = Promise.withResolvers<null>();
  const makingChanges: boolean[] = [];
  const pass: AllThumbnailsPass = new AllThumbnailsPass({
    maker: { make } as unknown as ThumbnailMaker,
    onMakingChanged: () => makingChanges.push(pass.isMaking),
    packedStore: { has: (key: string) => stored.has(key) } as PackedThumbnailStore,
    // Entries here changed in the order they were added, two to a page.
    readPage: (position) => {
      const entries = catalog.slice(position?.entry ?? 0, (position?.entry ?? 0) + 2);
      const end = entries.at(-1)?.entry;
      return { end: end === undefined ? null : { changeNumber: end, entry: end }, entries };
    },
    signal: closing.signal,
    whenDetailsRead: async () => {
      await detailsRead.promise;
    },
  });
  return {
    addPhotos: (...ids: string[]) => {
      for (const id of ids) {
        const entry = catalog.length + 1;
        catalog.push({
          entry,
          id,
          inode: String(entry),
          kind: 'image',
          modifiedMs: 1000,
          size: 10,
        });
      }
    },
    detailsRead: () => detailsRead.resolve(null),
    made,
    make,
    makingChanges,
    pass,
    storeThumbnailOf: (id: string) => {
      const entry = catalog.find((photo) => photo.id === id);
      stored.add((entry && entryThumbnailKey(entry)) ?? '');
    },
    stored,
  };
}

test('makes nothing while it is off, and every missing thumbnail once it is on', async () => {
  const { addPhotos, detailsRead, made, makingChanges, pass, storeThumbnailOf } = openPass();
  detailsRead();
  addPhotos('a.jpg', 'broken.jpg', 'b.jpg', 'c.jpg', 'd.jpg');
  storeThumbnailOf('b.jpg');
  pass.wake();
  await new Promise(setImmediate);
  expect(made).toEqual([]);

  pass.setEnabled(true);
  await vi.waitFor(() => expect(makingChanges).toEqual([true, false]), { interval: 1 });
  expect(made).toEqual(['a.jpg', 'c.jpg', 'd.jpg']);
});

test('looks only at what changed once woken, and at everything after starting over', async () => {
  const { addPhotos, detailsRead, made, make, pass, stored } = openPass();
  detailsRead();
  addPhotos('a.jpg', 'broken.jpg');
  pass.setEnabled(true);
  await vi.waitFor(() => expect(make).toHaveBeenCalledTimes(2), { interval: 1 });

  addPhotos('b.jpg');
  pass.wake();
  await vi.waitFor(() => expect(made).toEqual(['a.jpg', 'b.jpg']), { interval: 1 });
  // The broken one isn't tried again each time something changes.
  expect(make).toHaveBeenCalledTimes(3);

  stored.clear();
  pass.startOver();
  await vi.waitFor(() => expect(made).toEqual(['a.jpg', 'b.jpg', 'a.jpg', 'b.jpg']), {
    interval: 1,
  });
});

test('waits until photos’ details are read', async () => {
  const { addPhotos, detailsRead, made, pass } = openPass();
  addPhotos('a.jpg');
  pass.setEnabled(true);
  await new Promise(setImmediate);
  expect(made).toEqual([]);

  detailsRead();
  await vi.waitFor(() => expect(made).toEqual(['a.jpg']), { interval: 1 });
});

test('starts no more once it is turned off', async () => {
  const { addPhotos, detailsRead, make, pass } = openPass();
  detailsRead();
  addPhotos('a.jpg', 'b.jpg');
  const priorities: ReturnType<WantedThumbnail['priority']>[] = [];
  make.mockImplementation(({ priority }) => {
    priorities.push(priority());
    pass.setEnabled(false);
    priorities.push(priority());
    return Promise.resolve(new Uint8Array());
  });
  pass.setEnabled(true);
  await vi.waitFor(() => expect(pass.isMaking).toBe(false), { interval: 1 });
  await vi.waitFor(() => expect(priorities).toEqual(['background', null]), { interval: 1 });
  expect(make).toHaveBeenCalledOnce();
});
