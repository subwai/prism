import { makeSolidPng } from '#__tests__/test-media';
import { entryThumbnailKey } from '#library/thumbnails/entry-thumbnail-key';
import { ThumbnailMaker } from '#library/thumbnails/thumbnail-maker';
import { createThumbnailStream } from '#library/thumbnails/thumbnail-streamer';
import type { HostCatalogEntryRecord } from '#repositories/catalog-entries';
import { Catalog, prepareHostCatalog, STANDALONE_ROOT } from '@prism/catalog';
import { PhotoLibrary } from '@prism/library';
import { openPackedThumbnailStore } from '@prism/media';
import { readBinaryFrames, ThumbnailFrameHeaderSchema } from '@prism/sync';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { PassThrough } from 'node:stream';
import { expect, onTestFinished, test, vi } from 'vitest';

/** A library of two photos and a broken one, with none of their thumbnails made. */
async function openLibraryWithoutThumbnails() {
  const made = await mkdtemp(path.join(tmpdir(), 'prism-host-stream-'));
  const directory = await realpath(made);
  const root = path.join(directory, 'photos');
  const prepared = prepareHostCatalog(path.join(directory, 'library-catalog.db'));
  if (prepared.kind !== 'ready') {
    throw new Error('The test catalog did not open.');
  }
  const packedStore = await openPackedThumbnailStore(root);
  const library = PhotoLibrary.open(root, {
    connect: () => Catalog.inProcess(prepared.files, STANDALONE_ROOT, { views: false }),
  });
  onTestFinished(async () => {
    await library.close();
    await packedStore.close();
    await rm(directory, { force: true, recursive: true });
  });
  await writeFile(path.join(root, 'first.png'), makeSolidPng(8, 8, [40, 120, 210]));
  await writeFile(path.join(root, 'second.png'), makeSolidPng(8, 8, [210, 90, 60]));
  await writeFile(path.join(root, 'broken.png'), 'not a picture');

  const names = ['first.png', 'second.png', 'broken.png'];
  const entries = names.map((id, index): HostCatalogEntryRecord => ({
    entry: index + 1,
    id,
    inode: String(index + 1),
    kind: 1,
    modifiedMs: 1000,
    size: 100,
  }));
  const maker = new ThumbnailMaker({ library, packedStore });

  /** Asks for thumbnails as a client does, in the order of `ids`. */
  function openStream(ids: string[], signal = new AbortController().signal) {
    const stream = createThumbnailStream({
      entriesByNumber: new Map(entries.map((entry) => [entry.entry, entry])),
      items: ids.map((id) => ({
        entry: names.indexOf(id) + 1,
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
  return { entries, library, openStream, packedStore };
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
  const { library, openStream } = await openLibraryWithoutThumbnails();
  const reading = Promise.withResolvers<null>();
  const mayRead = Promise.withResolvers<null>();
  const resolve = library.resolve.bind(library);
  vi.spyOn(library, 'resolve').mockImplementation(async (id) => {
    reading.resolve(null);
    await mayRead.promise;
    return resolve(id);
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
  const { entries, openStream, packedStore } = await openLibraryWithoutThumbnails();
  const second = entries[1] as HostCatalogEntryRecord;
  await packedStore.put(entryThumbnailKey(second) ?? '', Buffer.from('stored'));

  const answers = await readAnswers(openStream(['first.png', 'broken.png', 'second.png']));
  expect(answers[0]).toBe('2 thumbnail');
  expect(answers.slice(1).toSorted()).toEqual(['1 thumbnail', '3 missing']);
});

test('while the library’s disk is offline, thumbnails wait instead of being reported missing', async () => {
  const { library, openStream } = await openLibraryWithoutThumbnails();
  library.scheduler.setPaused('offline', true);
  let hasAnswered = false;
  const answers = readAnswers(openStream(['first.png'])).finally(() => {
    hasAnswered = true;
  });
  await vi.waitFor(() => expect(library.scheduler.jobCounts().thumbnail.waiting).toBe(1));
  expect(hasAnswered).toBe(false);

  library.scheduler.setPaused('offline', false);
  expect(await answers).toEqual(['1 thumbnail']);
});
