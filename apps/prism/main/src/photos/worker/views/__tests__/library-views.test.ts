import {
  fixture,
  jpeg,
  openLibrary,
  SETTLED,
  spec,
} from '#photos/worker/views/__tests__/library-fixtures';
import { LibraryViews } from '#photos/worker/views/library-views';
import { type Catalog, prepareIndex } from '@prism/catalog';
import type { Indexer } from '@prism/library';
import { emptyFilter } from '@prism/shared';
import { mkdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, vi } from 'vitest';

test.concurrent('a view opens with what the catalog has, and fills in as its folders are read', async ({
  onTestFinished,
}) => {
  const root = await fixture(onTestFinished);
  await mkdir(path.join(root, 'a', 'b'), { recursive: true });
  await writeFile(path.join(root, 'top.jpg'), '');
  await writeFile(path.join(root, 'a', 'one.jpg'), '');
  await writeFile(path.join(root, 'a', 'b', 'two.mov'), '');
  const { ids, open, stateOf } = await openLibrary(root, undefined, onTestFinished);

  const grid = await open();
  // A library the catalog has never read opens empty, without waiting for the disk.
  expect(stateOf(grid)).toMatchObject({ count: 0, loading: true });
  await vi.waitFor(async () => expect(await ids(grid)).toEqual(['a', 'top.jpg']), SETTLED);

  const filmstrip = await open({ recursive: true, show: 'media' });
  await vi.waitFor(() => expect(stateOf(filmstrip).loading).toBe(false), SETTLED);
  await vi.waitFor(async () => {
    expect(await ids(filmstrip)).toEqual(['top.jpg', 'a/one.jpg', 'a/b/two.mov']);
  }, SETTLED);
  expect(stateOf(filmstrip).errorCount).toBe(0);
});

test.concurrent('photos’ details are read in the background, for filters and the sort by date taken', async ({
  onTestFinished,
}) => {
  const root = await fixture(onTestFinished);
  await jpeg(path.join(root, 'a.jpg'), 'EOS R5', '2024:01:01 00:00:00');
  await jpeg(path.join(root, 'b.jpg'), 'EOS R6', '2020:01:01 00:00:00');
  const { ids, open, stateOf, views } = await openLibrary(root, undefined, onTestFinished);

  const viewId = await open({ sort: 'taken' });
  await vi.waitFor(
    () => expect(stateOf(viewId)).toMatchObject({ count: 2, loading: false, unread: 0 }),
    SETTLED,
  );
  expect(await ids(viewId)).toEqual(['b.jpg', 'a.jpg']);
  const facets = await views.facets(viewId);
  expect(facets.fields.camera.map(({ value }) => value)).toEqual(['Canon EOS R5', 'Canon EOS R6']);

  const filtered = await open({
    filter: { ...emptyFilter(), camera: ['Canon EOS R6'] },
  });
  expect(await ids(filtered)).toEqual(['b.jpg']);
});

test.concurrent('background reads make way while thumbnails are being made', async ({
  onTestFinished,
}) => {
  const root = await fixture(onTestFinished);
  await jpeg(path.join(root, 'a.jpg'), 'EOS R5');
  const { library, open, stateOf, views } = await openLibrary(root, undefined, onTestFinished);
  const made = Promise.withResolvers<null>();
  library.scheduler.run(
    'thumbnail',
    'on show',
    () => 'visible',
    () => made.promise,
  );

  const viewId = await open();
  await new Promise((resolve) => {
    setTimeout(resolve, 700);
  });
  expect((await views.facets(viewId)).unread).toBe(1);
  made.resolve(null);
  await vi.waitFor(() => expect(stateOf(viewId).unread).toBe(0), SETTLED);
});

test.concurrent('changes on disk reach views without reading their folders again', async ({
  onTestFinished,
}) => {
  const root = await fixture(onTestFinished);
  await writeFile(path.join(root, 'a.jpg'), '');
  const { ids, library, open } = await openLibrary(root, undefined, onTestFinished);
  const viewId = await open();
  await vi.waitFor(async () => expect(await ids(viewId)).toEqual(['a.jpg']), SETTLED);

  await writeFile(path.join(root, 'b.jpg'), '');
  await rm(path.join(root, 'a.jpg'));
  await library.describeChanges([
    { id: 'a.jpg', parentId: '.' },
    { id: 'b.jpg', parentId: '.' },
  ]);
  await vi.waitFor(async () => expect(await ids(viewId)).toEqual(['b.jpg']), SETTLED);
});

test.concurrent('a library opened again shows the catalog at once, with the details read before', async ({
  onTestFinished,
}) => {
  const root = await fixture(onTestFinished);
  const indexFile = path.join(await fixture(onTestFinished), 'index.db');
  await mkdir(path.join(root, 'deep'));
  await jpeg(path.join(root, 'deep', 'a.jpg'), 'EOS R5');
  const first = await openLibrary(root, prepareIndex(indexFile), onTestFinished);
  const viewId = await first.open({ recursive: true, show: 'media' });
  await vi.waitFor(() => {
    expect(first.stateOf(viewId)).toMatchObject({ count: 1, loading: false, unread: 0 });
  }, SETTLED);
  await first.library.close();

  const again = await openLibrary(root, prepareIndex(indexFile), onTestFinished);
  const reopened = await again.open({ recursive: true, show: 'media' });
  expect(again.stateOf(reopened)).toMatchObject({ count: 1, unread: 0 });
  expect(await again.ids(reopened)).toEqual(['deep/a.jpg']);
});

test.concurrent('details read in one library are found again by another holding the same photo', async ({
  onTestFinished,
}) => {
  const root = await fixture(onTestFinished);
  const indexFile = prepareIndex(path.join(await fixture(onTestFinished), 'index.db'));
  await mkdir(path.join(root, 'inner'));
  const file = path.join(root, 'inner', 'a.jpg');
  // A whole second, which setting the time again can match exactly.
  const taken = new Date(2024, 0, 1);
  await jpeg(file, 'EOS R5');
  await utimes(file, taken, taken);
  const camera = async (folder: string, directoryId: string) => {
    const opened = await openLibrary(folder, indexFile, onTestFinished);
    const viewId = await opened.open({ directoryId, sort: 'taken' });
    await vi.waitFor(
      () => expect(opened.stateOf(viewId)).toMatchObject({ count: 1, loading: false, unread: 0 }),
      SETTLED,
    );
    const { version } = opened.stateOf(viewId);
    const [photo] = (await opened.views.rows(viewId, version, 0, 1)) ?? [];
    await opened.library.close();
    return photo?.exif?.camera;
  };
  expect(await camera(path.join(root, 'inner'), '.')).toBe('Canon EOS R5');

  // Rewritten in place with the same size and time, it looks unchanged, so the cache answers.
  const before = await stat(file);
  await jpeg(file, 'EOS R6');
  expect((await stat(file)).size).toBe(before.size);
  await utimes(file, taken, taken);
  expect(await camera(root, 'inner')).toBe('Canon EOS R5');

  // Any other edit reads it again.
  await utimes(file, taken, new Date(taken.getTime() + 5000));
  expect(await camera(root, 'inner')).toBe('Canon EOS R6');
});

test.concurrent("a batch's views hold its changes at once, and no older version is sent after", async ({
  onTestFinished,
}) => {
  const root = await fixture(onTestFinished);
  await jpeg(path.join(root, 'a.jpg'), 'EOS R5');
  const { library, open, stateOf, views } = await openLibrary(root, undefined, onTestFinished);
  const viewId = await open();
  await vi.waitFor(
    () => expect(stateOf(viewId)).toMatchObject({ count: 1, loading: false }),
    SETTLED,
  );
  await jpeg(path.join(root, 'b.jpg'), 'EOS R5');
  const sendState = vi.fn();
  views.onNewVersion(sendState);
  await library.describeChanges([{ id: 'b.jpg', parentId: '.' }]);
  const [state] = await views.current();
  expect(state).toMatchObject({ count: 2, viewId });
  expect(state?.version).toBeGreaterThan(stateOf(viewId).version);
  const rows = await views.rows(viewId, state?.version ?? 0, 0, 2);
  expect(rows?.map(({ id }) => id)).toEqual(['a.jpg', 'b.jpg']);
  // The catalog's own version of the same writes has nothing new; only later ones are sent, such
  // as once the photo's details are read.
  await new Promise((resolve) => {
    setTimeout(resolve, 600);
  });
  for (const [later] of sendState.mock.calls) {
    expect(later.version).toBeGreaterThan(state?.version ?? 0);
  }
});

test.concurrent('reloading open views reads every open view again in full after a refresh', async ({
  onTestFinished,
}) => {
  const root = await fixture(onTestFinished);
  await writeFile(path.join(root, 'a.jpg'), 'a');
  const { library, open, stateOf, views } = await openLibrary(root, undefined, onTestFinished);
  const viewId = await open();
  await vi.waitFor(
    () => expect(stateOf(viewId)).toMatchObject({ count: 1, loading: false }),
    SETTLED,
  );

  await writeFile(path.join(root, 'a.jpg'), 'longer still');
  library.forget();
  views.reloadOpenViews();
  await vi.waitFor(async () => {
    const { version } = stateOf(viewId);
    const rows = await views.rows(viewId, version, 0, 1);
    expect(rows?.[0]?.metadata?.size).toBe(12);
  }, SETTLED);
});

/** Unsubscribes from what the fake catalog never sends. */
function unsubscribe() {
  // Nothing to stop.
}

test('a view the catalog fails to open stops the read it started', async () => {
  const reads: AbortSignal[] = [];
  const settled = Promise.resolve();
  const views = new LibraryViews({
    catalog: {
      call: (method: string) =>
        method === 'openView' ? Promise.reject(new Error('The catalog is closed.')) : settled,
      onEvent: () => unsubscribe,
    } as unknown as Catalog,
    details: {
      setUrgent: vi.fn(),
      start: vi.fn(),
      wake: vi.fn(),
    },
    indexer: {
      index(_scope: unknown, signal: AbortSignal) {
        reads.push(signal);
        return { done: settled, error: null, errors: [], finished: false };
      },
    } as unknown as Indexer,
    signal: new AbortController().signal,
  });
  await expect(views.open(spec())).rejects.toThrow('The catalog is closed.');
  expect(reads.map((signal) => signal.aborted)).toEqual([true]);
});
