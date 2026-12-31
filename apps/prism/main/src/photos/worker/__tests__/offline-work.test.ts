import { folder } from '#photos/worker/__tests__/launches';
import { openWindow } from '#photos/worker/__tests__/window';
import { PhotoLibrary, Share, type ShareState } from '@prism/library';
import { type generateThumbnail, storeThumbnailBytes } from '@prism/media';
import type { ThumbnailResult } from '@prism/shared';
import { rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';

const fakeGenerateThumbnail: typeof generateThumbnail = async (cache, options) => {
  await storeThumbnailBytes(cache, options.key, Buffer.from('fake-webp-thumb'));
};

/** A library holding `photo.png`, read once, on a share that is as `share.state` says. */
async function library() {
  const root = await folder('offline-work-');
  await writeFile(path.join(root, 'photo.png'), 'img');
  const share = { state: 'online' as ShareState };
  const opened = PhotoLibrary.open(root, {
    share: new Share(() => Promise.resolve({ state: share.state })),
  });
  onTestFinished(() => opened.close());
  await opened.readFolder('.');
  const cache = await folder('offline-work-cache-');
  return {
    library: opened,
    root,
    share,
    ...openWindow(opened, cache, undefined, { generateThumbnail: fakeGenerateThumbnail }),
  };
}

test('a thumbnail asked for while the share is offline is made once it is back, not nextThumbnailResult as failed', async () => {
  const { library: photos, root, share, show, nextThumbnailResult } = await library();
  await rename(root, `${root}-away`);
  share.state = 'offline';
  await photos.share.check();
  const results: ThumbnailResult[] = [];
  const made = nextThumbnailResult('photo.png').then((result) => {
    results.push(result);
    return result;
  });
  await show(['photo.png']);
  await vi.waitFor(() => expect(photos.scheduler.jobCounts().thumbnail.waiting).toBe(1), {
    interval: 1,
  });
  expect(results).toEqual([]);
  await rename(`${root}-away`, root);
  share.state = 'online';
  await photos.share.check();
  await expect(made).resolves.toMatchObject({ status: 'ready' });
});

test('an original asked for while the share is offline says so at once', async () => {
  const { backend, library: photos, share } = await library();
  share.state = 'offline';
  await photos.share.check();
  await expect(backend.original('photo.png')).rejects.toThrow(
    'The share this library is on is offline.',
  );
  await expect(backend.originalToShow('photo.png', 'full')).rejects.toThrow(
    'The share this library is on is offline.',
  );
});

test('what the library is busy with says while the share is offline', async () => {
  const { library: photos, share } = await library();
  const offlineStates: boolean[] = [];
  photos.activity.onChange(() => offlineStates.push(photos.activity.current().offline));
  share.state = 'offline';
  await photos.share.check();
  expect(offlineStates).toContain(true);
  expect(photos.activity.current().offline).toBe(true);
  share.state = 'online';
  await photos.share.check();
  expect(offlineStates.at(-1)).toBe(false);
});
