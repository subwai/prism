import { openWindow } from '#photos/worker/__tests__/window';
import { LIMITS, PhotoLibrary } from '@prism/library';
import { type generateThumbnail, storeThumbnailBytes } from '@prism/media';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { expect, onTestFinished, test, vi } from 'vitest';

const fakeGenerateThumbnail: typeof generateThumbnail = async (cache, options) => {
  await storeThumbnailBytes(cache, options.key, Buffer.from('fake-webp-thumb'));
};

/** A library of two photos, whose decodes are all taken until `free` is called. */
async function busyLibrary() {
  const root = await mkdtemp(path.join(tmpdir(), 'screen-contents-'));
  await Promise.all(['a.png', 'b.png'].map((name) => writeFile(path.join(root, name), 'img')));
  const library = PhotoLibrary.open(await realpath(root));
  onTestFinished(async () => {
    await library.close();
    await rm(root, { force: true, recursive: true });
  });
  await library.readFolder('.');
  const window = openWindow(library, path.join(root, 'cache'), undefined, {
    generateThumbnail: fakeGenerateThumbnail,
  });
  const decodes = Promise.withResolvers<null>();
  for (let index = 0; index < LIMITS.thumbnail.visible; index += 1) {
    library.scheduler
      .run(
        'thumbnail',
        `busy ${index}`,
        () => 'visible',
        () => decodes.promise,
      )
      .catch(() => null);
  }
  await setImmediate();
  return { ...window, free: () => decodes.resolve(null) };
}

test('the thumbnail of an entry on show is made in its turn and nextThumbnailResult of', async () => {
  const { show, nextThumbnailResult, free } = await busyLibrary();
  const made = nextThumbnailResult('a.png');
  await show(['a.png']);
  free();
  await expect(made).resolves.toMatchObject({ status: 'ready' });
});

test('a thumbnail the window stops showing before its turn is dropped, and made once on show again', async () => {
  const { show, nextThumbnailResult, free } = await busyLibrary();
  const left = vi.fn();
  nextThumbnailResult('a.png').then(left, left);
  const kept = nextThumbnailResult('b.png');
  await show(['a.png', 'b.png']);
  await show(['b.png']);
  free();
  await expect(kept).resolves.toMatchObject({ status: 'ready' });
  expect(left).not.toHaveBeenCalled();
  const back = nextThumbnailResult('a.png');
  await show(['a.png']);
  await expect(back).resolves.toMatchObject({ status: 'ready' });
});
