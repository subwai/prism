import type { ThumbnailMaker, WantedThumbnail } from '#library/thumbnails/thumbnail-maker';
import { createThumbnailStream } from '#library/thumbnails/thumbnail-streamer';
import type { HostCatalogEntryRecord } from '#repositories/catalog-entries';
import { entryThumbnailKey, type PackedThumbnailStore } from '@prism/media';
import { readBinaryFrames, ThumbnailFrameHeaderSchema } from '@prism/sync';
import type { PassThrough } from 'node:stream';
import { expect, test } from 'vitest';

const NAMES = ['first.png', 'second.png', 'broken.png'];
const ENTRIES: HostCatalogEntryRecord[] = NAMES.map((id, index) => ({
  entry: index + 1,
  id,
  inode: String(index + 1),
  kind: 1,
  modifiedMs: 1000,
  size: 100,
}));

/** An in-memory thumbnail store and fake maker (no sharp, no SQLite) for streaming tests. */
function makeFakeStreamer(
  onMake?: (wanted: WantedThumbnail, stored: Map<string, Uint8Array>) => Promise<Uint8Array>,
) {
  const stored = new Map<string, Uint8Array>();
  const inFlight = new Map<string, Promise<Uint8Array>>();

  const packedStore = {
    get: (key: string) => Promise.resolve(stored.get(key) ?? null),
    put: (key: string, bytes: Uint8Array) => {
      stored.set(key, bytes);
      return Promise.resolve();
    },
  } as unknown as PackedThumbnailStore;

  const defaultMake = (wanted: WantedThumbnail): Promise<Uint8Array> => {
    const existing = stored.get(wanted.key);
    if (existing) {
      return Promise.resolve(existing);
    }
    const running = inFlight.get(wanted.key);
    if (running) {
      return running;
    }
    const task = (async () => {
      try {
        let bytes: Uint8Array;
        if (onMake) {
          bytes = await onMake(wanted, stored);
        } else if (wanted.entryId === 'broken.png') {
          throw new Error('not a picture');
        } else {
          bytes = new Uint8Array([1, 2, 3]);
        }
        stored.set(wanted.key, bytes);
        return bytes;
      } finally {
        inFlight.delete(wanted.key);
      }
    })();
    inFlight.set(wanted.key, task);
    return task;
  };

  const maker = { make: defaultMake } as unknown as ThumbnailMaker;

  /** Asks for thumbnails as a client does, in the order of `ids`. */
  function openStream(ids: string[], signal = new AbortController().signal) {
    const stream = createThumbnailStream({
      entriesByNumber: new Map(ENTRIES.map((entry) => [entry.entry, entry])),
      items: ids.map((id) => ({
        entry: NAMES.indexOf(id) + 1,
        priority: 'visible',
        thumbnailKey: 'as-the-client-computed-it',
      })),
      maker,
      packedStore,
      signal,
    });
    stream.on('error', () => null);
    return stream;
  }

  return { entries: ENTRIES, openStream, packedStore, stored };
}

/** What the stream answered about each entry, in order. */
async function readAnswers(stream: PassThrough): Promise<string[]> {
  const answers: string[] = [];
  for await (const { header } of readBinaryFrames(stream, { schema: ThumbnailFrameHeaderSchema })) {
    answers.push(`${header.entry} ${header.kind}`);
  }
  return answers;
}

test('a thumbnail being made as its client scrolls on is finished for the client’s next request', async () => {
  const reading = Promise.withResolvers<null>();
  const mayRead = Promise.withResolvers<null>();
  const { openStream } = makeFakeStreamer(async ({ entryId }) => {
    if (entryId === 'first.png') {
      reading.resolve(null);
      await mayRead.promise;
    }
    return new Uint8Array([9, 8, 7]);
  });

  const scrolledOn = new AbortController();
  openStream(['first.png'], scrolledOn.signal);
  await reading.promise;
  scrolledOn.abort();
  const answers = readAnswers(openStream(['first.png', 'second.png']));
  mayRead.resolve(null);
  expect((await answers).toSorted()).toEqual(['1 thumbnail', '2 thumbnail']);
});

test('sends stored thumbnails before making others, and says which can’t be made', async () => {
  const { entries, openStream, packedStore } = makeFakeStreamer();
  const second = entries[1] as HostCatalogEntryRecord;
  await packedStore.put(entryThumbnailKey(second) ?? '', Buffer.from('stored'));

  const answers = await readAnswers(openStream(['first.png', 'broken.png', 'second.png']));
  expect(answers[0]).toBe('2 thumbnail');
  expect(answers.slice(1).toSorted()).toEqual(['1 thumbnail', '3 missing']);
});

test('while the library’s disk is offline, thumbnails wait instead of being reported missing', async () => {
  const waiting = Promise.withResolvers<null>();
  const backOnline = Promise.withResolvers<null>();
  const { openStream } = makeFakeStreamer(async () => {
    waiting.resolve(null);
    await backOnline.promise;
    return new Uint8Array([4, 5, 6]);
  });

  let hasAnswered = false;
  const answers = readAnswers(openStream(['first.png'])).finally(() => {
    hasAnswered = true;
  });
  await waiting.promise;
  await new Promise(setImmediate);
  expect(hasAnswered).toBe(false);

  backOnline.resolve(null);
  expect(await answers).toEqual(['1 thumbnail']);
});
