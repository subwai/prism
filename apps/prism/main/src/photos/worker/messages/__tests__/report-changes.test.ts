import { WorkerBackend } from '#photos/worker/messages/backend';
import { reportChanges } from '#photos/worker/messages/report-changes';
import { LibraryViews } from '#photos/worker/views/library-views';
import { PhotoLibrary } from '@prism/library';
import { thumbnailCache } from '@prism/media';
import type { WorkerEvent } from '@prism/shared';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { expect, onTestFinished, test, vi } from 'vitest';

const PHOTO = 'Trips/photo.png';

function image(file: string, width = 800) {
  return sharp({ create: { background: '#4678ab', channels: 3, height: 600, width } })
    .png()
    .toFile(file);
}

test('a photo on show that is rewritten is sent as stale, and only then made again', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'photo-report-changes-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  await mkdir(path.join(root, 'Trips'));
  await image(path.join(root, PHOTO));
  const library = PhotoLibrary.open(await realpath(root));
  onTestFinished(() => library.close());
  await library.readFolder('.');
  await library.readFolder('Trips');
  await library.original(PHOTO);

  const sendEvent = vi.fn<(event: WorkerEvent) => void>();
  const views = new LibraryViews(library);
  const backend = new WorkerBackend({
    cache: thumbnailCache(path.join(root, 'cache')),
    library,
    sendEvent,
    views,
  });
  const thumbnails = () =>
    sendEvent.mock.calls.flatMap(([event]) => (event.kind === 'thumbnail' ? [event] : []));
  await backend.reportScreenContents({ foldersToRead: [], shown: [PHOTO], views: [] });
  await vi.waitFor(() => expect(thumbnails()).toHaveLength(1));
  await image(path.join(root, PHOTO), 80);
  const stale = vi.spyOn(backend, 'remakeStaleThumbnails');
  reportChanges(
    { backend, library, sendEvent, views },
    { changed: [{ id: PHOTO, parentId: 'Trips' }], everything: false },
  );
  await vi.waitFor(() => expect(thumbnails()).toHaveLength(2));
  // Made again only once the window was sent word to drop the old one, so it cannot arrive first.
  const staleEvent = sendEvent.mock.calls.findIndex(([event]) => event.kind === 'stale');
  expect(sendEvent.mock.invocationCallOrder[staleEvent]).toBeLessThan(
    stale.mock.invocationCallOrder[0] ?? 0,
  );
  const [before, after] = thumbnails();
  expect(after?.thumbnail.status).toBe('ready');
  expect(after).not.toEqual(before);
});
