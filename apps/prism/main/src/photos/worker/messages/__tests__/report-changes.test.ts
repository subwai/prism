import { WorkerBackend } from '#photos/worker/messages/backend';
import { reportChanges } from '#photos/worker/messages/report-changes';
import { LibraryViews } from '#photos/worker/views/library-views';
import { PhotoLibrary } from '@prism/library';
import { type generateThumbnail, storeThumbnailBytes, thumbnailCache } from '@prism/media';
import type { WorkerEvent } from '@prism/shared';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';

const PHOTO = 'Trips/photo.png';

const fakeGenerateThumbnail: typeof generateThumbnail = async (cache, options) => {
  await storeThumbnailBytes(cache, options.key, Buffer.from('fake-webp-thumb'));
};

test('a photo on show that is rewritten is sent as stale, and only then made again', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'photo-report-changes-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  await mkdir(path.join(root, 'Trips'));
  await writeFile(path.join(root, PHOTO), 'before');
  const library = PhotoLibrary.open(await realpath(root));
  onTestFinished(() => library.close());
  await library.readFolder('.');
  await library.readFolder('Trips');
  await library.original(PHOTO);

  const firstThumbnail = Promise.withResolvers<null>();
  const secondThumbnail = Promise.withResolvers<null>();
  let thumbnailCount = 0;
  const sendEvent = vi.fn<(event: WorkerEvent) => void>((event) => {
    if (event.kind === 'thumbnail') {
      thumbnailCount += 1;
      if (thumbnailCount === 1) {
        firstThumbnail.resolve(null);
      } else if (thumbnailCount === 2) {
        secondThumbnail.resolve(null);
      }
    }
  });
  const views = new LibraryViews(library);
  const backend = new WorkerBackend({
    cache: thumbnailCache(path.join(root, 'cache')),
    generateThumbnail: fakeGenerateThumbnail,
    library,
    sendEvent,
    views,
  });
  const thumbnails = () =>
    sendEvent.mock.calls.flatMap(([event]) => (event.kind === 'thumbnail' ? [event] : []));
  await backend.reportScreenContents({ foldersToRead: [], shown: [PHOTO], views: [] });
  await firstThumbnail.promise;
  await writeFile(path.join(root, PHOTO), 'rewritten-with-new-size');
  const stale = vi.spyOn(backend, 'remakeStaleThumbnails');
  reportChanges(
    { backend, library, sendEvent, views },
    { changed: [{ id: PHOTO, parentId: 'Trips' }], everything: false },
  );
  await secondThumbnail.promise;
  // Made again only once the window was sent word to drop the old one, so it cannot arrive first.
  const staleEvent = sendEvent.mock.calls.findIndex(([event]) => event.kind === 'stale');
  expect(sendEvent.mock.invocationCallOrder[staleEvent]).toBeLessThan(
    stale.mock.invocationCallOrder[0] ?? 0,
  );
  const [before, after] = thumbnails();
  expect(after?.thumbnail.status).toBe('ready');
  expect(after).not.toEqual(before);
});
