import { openWindow } from '#photos/worker/__tests__/window';
import { findCachedThumbnail } from '#photos/worker/on-screen/cached-thumbnails';
import { prepareIndex, prepareRatings } from '@prism/catalog';
import { PhotoLibrary } from '@prism/library';
import { type CallCounts, countFileSystemCalls } from '@prism/library/testing';
import { thumbnailCache } from '@prism/media';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { expect, onTestFinished, test } from 'vitest';

const PHOTOS = 10;

/** The file-system calls `run` makes inside `root`. */
async function callsOf(root: string, run: () => Promise<unknown>): Promise<CallCounts> {
  const counter = countFileSystemCalls(root);
  try {
    await run();
  } finally {
    counter.stop();
  }
  return counter.counts();
}

test("making a thumbnail reads the photo once, and a cached one isn't looked at", async () => {
  const made = await mkdtemp(path.join(tmpdir(), 'worker-fs-calls-'));
  const scratch = await realpath(made);
  onTestFinished(() => rm(scratch, { force: true, recursive: true }));
  const root = path.join(scratch, 'library');
  const catalog = path.join(scratch, 'catalog');
  const cacheFolder = path.join(scratch, 'cache');
  await mkdir(root);
  await mkdir(catalog);
  const photo = await sharp({ create: { background: 'red', channels: 3, height: 8, width: 8 } })
    .jpeg()
    .toBuffer();
  const shown = Array.from({ length: PHOTOS }, (_unused, index) => `${index}.jpg`);
  await Promise.all(shown.map((name) => writeFile(path.join(root, name), photo)));

  const files = {
    index: prepareIndex(path.join(catalog, 'index.db')),
    ratings: prepareRatings(path.join(catalog, 'ratings.db')),
  };
  const first = PhotoLibrary.open(root, { files });
  try {
    await first.checkEveryFolder();
  } finally {
    await first.close();
  }

  const library = PhotoLibrary.open(root, { files });
  onTestFinished(() => library.close());
  const window = openWindow(library, path.join(cacheFolder, 'thumbnails'));
  const making = await callsOf(root, async () => {
    const results = Promise.all(shown.map((id) => window.nextThumbnailResult(id)));
    await window.show(shown);
    await results;
  });
  // Found inside the library, looked at for its key, read, and looked at again to check it did
  // not change while its thumbnail was made.
  expect(making).toEqual({
    readFile: shown.length,
    realpath: shown.length,
    stat: 2 * shown.length,
  });

  const cache = thumbnailCache(path.join(cacheFolder, 'thumbnails'));
  const finding = await callsOf(root, () =>
    Promise.all(shown.map((id) => findCachedThumbnail(library, cache, id))),
  );
  expect(finding).toEqual({});
});
