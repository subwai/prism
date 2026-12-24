import { type FakeFile, FakePrimary, stateOf } from '#mirror/__tests__/fake-primary';
import {
  checkOnce,
  makeTestMirror,
  makeTestPuller,
  readKeptFiles,
  readLibrary,
} from '#mirror/__tests__/test-mirror';
import { findMirrorProgress } from '#repositories/mirror-progress';
import type { OperationChange } from '@prism/sync';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, onTestFinished, test, vi } from 'vitest';

const BEACH: FakeFile = { content: 'a photo of a beach', modifiedTimeMs: 1_700_000_000_123 };
const FOREST: FakeFile = { content: 'a photo of a forest', modifiedTimeMs: 1_700_000_100_000 };

/** A rating: the `*****` in the file's text changes, and its length doesn't. */
function ratingOf(before: FakeFile): { after: FakeFile; change: OperationChange } {
  const after = { content: 'rated ***** beach', modifiedTimeMs: before.modifiedTimeMs + 3 };
  return {
    after,
    change: {
      after: stateOf(after),
      before: stateOf(before),
      changedRanges: [{ length: 5, offset: 6 }],
      kind: 'change-file',
      path: 'beach.jpg',
    },
  };
}

describe('changing a file in place', () => {
  test('writes only the changed bytes, and keeps the ones it replaced', async () => {
    const [mirror, primary] = [await makeTestMirror(), new FakePrimary()];
    const unrated = { content: 'rated ----- beach', modifiedTimeMs: 1_700_000_000_000 };
    primary.addFile('beach.jpg', unrated);
    await checkOnce(mirror, primary);
    const { after, change } = ratingOf(unrated);
    primary.files.set('beach.jpg', after);
    primary.log(change);

    // One size and 3 ms apart, as two quick edits may be: they must not pass for one version.
    expect(await checkOnce(mirror, primary)).toBeNull();
    expect(await readLibrary(mirror)).toEqual({ 'beach.jpg': after.content });
    expect(primary.byteRequests.at(-1)?.ranges).toEqual([{ length: 5, offset: 6 }]);
    const kept = (await readKeptFiles(mirror))['beach.jpg.replaced-bytes']?.split('\n');
    expect(JSON.parse(kept?.[0] ?? '')).toEqual({
      path: 'beach.jpg',
      ranges: [{ length: 5, offset: 6 }],
      sizeBytes: 17,
    });
    expect(kept?.[1]).toBe('-----');
  });

  test('copies the whole file when the mirror’s copy isn’t the one that was edited', async () => {
    const [mirror, primary] = [await makeTestMirror(), new FakePrimary()];
    const unrated = { content: 'rated ----- beach', modifiedTimeMs: 1_700_000_000_000 };
    primary.addFile('beach.jpg', unrated);
    await checkOnce(mirror, primary);
    await writeFile(path.join(mirror.folder, 'beach.jpg'), 'rated ----- bench');
    const { after, change } = ratingOf(unrated);
    primary.files.set('beach.jpg', after);
    primary.log(change);

    expect(await checkOnce(mirror, primary)).toBeNull();
    expect(await readLibrary(mirror)).toEqual({ 'beach.jpg': after.content });
    expect(primary.byteRequests.at(-1)?.ranges).toEqual([{ length: 17, offset: 0 }]);
  });
});

describe('copying files', () => {
  test('carries on a download that was cut off', async () => {
    const [mirror, primary] = [await makeTestMirror(), new FakePrimary()];
    primary.addFile('beach.jpg', BEACH);
    primary.cutOffAfterBytes = 7;
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const puller = makeTestPuller(mirror, primary);
    await puller.underWay;
    expect(puller.problem).toEqual({ kind: 'failed', message: 'The connection was cut off.' });

    primary.cutOffAfterBytes = null;
    vi.advanceTimersToNextTimer();
    await puller.underWay;
    expect(puller.problem).toBeNull();
    await puller.close();
    expect(await readLibrary(mirror)).toEqual({ 'beach.jpg': BEACH.content });
    expect(primary.byteRequests.at(-1)?.ranges).toEqual([
      { length: BEACH.content.length - 7, offset: 7 },
    ]);
  });

  test('starts a cut-off download again after a restart, as a power cut may have hurt it', async () => {
    const [mirror, primary] = [await makeTestMirror(), new FakePrimary()];
    primary.addFile('beach.jpg', BEACH);
    primary.cutOffAfterBytes = 7;
    await checkOnce(mirror, primary);
    expect(await readLibrary(mirror)).toEqual({});

    primary.cutOffAfterBytes = null;
    expect(await checkOnce(mirror, primary)).toBeNull();
    expect(await readLibrary(mirror)).toEqual({ 'beach.jpg': BEACH.content });
    expect(primary.byteRequests.at(-1)?.ranges).toEqual([
      { length: BEACH.content.length, offset: 0 },
    ]);
  });

  test('copies the newest first, and goes on past a file the primary can’t read', async () => {
    const [mirror, primary] = [await makeTestMirror(), new FakePrimary()];
    primary.addFile('first.jpg', BEACH);
    primary.addFile('unreadable.jpg', FOREST);
    primary.addFile('last.jpg', BEACH);
    primary.failingPaths.set('unreadable.jpg', 500);
    await checkOnce(mirror, primary);
    expect(primary.byteRequests.map((request) => request.path)).toEqual([
      'last.jpg',
      'unreadable.jpg',
      'first.jpg',
    ]);
    expect(Object.keys(await readLibrary(mirror))).toEqual(['first.jpg', 'last.jpg']);

    primary.failingPaths.clear();
    await checkOnce(mirror, primary);
    expect(Object.keys(await readLibrary(mirror))).toContain('unreadable.jpg');
  });

  test('waits for the next entry when a file changed again before it was copied', async () => {
    const [mirror, primary] = [await makeTestMirror(), new FakePrimary()];
    primary.addFile('clip.mov', { content: 'half a cl', modifiedTimeMs: 1_700_000_000_000 });
    const whole = { content: 'half a clip, and the rest', modifiedTimeMs: 1_700_000_005_000 };
    primary.files.set('clip.mov', whole);
    await checkOnce(mirror, primary);
    expect(await readLibrary(mirror)).toEqual({});

    primary.log({
      after: stateOf(whole),
      before: { modifiedTimeMs: 1_700_000_000_000, sizeBytes: 9 },
      changedRanges: null,
      kind: 'change-file',
      path: 'clip.mov',
    });
    expect(await checkOnce(mirror, primary)).toBeNull();
    expect(await readLibrary(mirror)).toEqual({ 'clip.mov': whole.content });
  });

  test('goes on following the log while the disk is nearly full', async () => {
    const mirror = await makeTestMirror({ minimumFreeBytes: Number.MAX_SAFE_INTEGER });
    const primary = new FakePrimary();
    primary.addFile('beach.jpg', BEACH);
    expect(await checkOnce(mirror, primary)).toEqual({ kind: 'low-on-space' });
    expect(findMirrorProgress(mirror.db).lastApplied?.sequence).toBe(1);
    expect(primary.byteRequests).toEqual([]);
  });
});
