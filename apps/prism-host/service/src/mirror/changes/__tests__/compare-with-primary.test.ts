import { type FakeFile, FakePrimary, targetOf } from '#mirror/__tests__/fake-primary';
import {
  checkOnce,
  makeNewMirror,
  makeTestMirror,
  makeTestPuller,
  NOW_MS,
  readKeptFiles,
  readLibrary,
} from '#mirror/__tests__/test-mirror';
import { findMirrorProgress } from '#repositories/mirror-progress';
import { countMissingFiles } from '#repositories/missing-files';
import { MASS_CHANGE_FILE_LIMIT } from '@prism/sync';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const BEACH: FakeFile = { content: 'a photo of a beach', modifiedTimeMs: 1_700_000_000_123 };
const FOREST: FakeFile = { content: 'a photo of a forest', modifiedTimeMs: 1_700_000_100_000 };
const LAKE: FakeFile = { content: 'a photo of a lake', modifiedTimeMs: 1_700_000_200_000 };

/** Logs that the folder `Old`, with `fileCount` files, is now `New`. */
function logFolderMove(primary: FakePrimary, fileCount: number): void {
  const target = { fileCount, kind: 'folder' } as const;
  primary.log({ fromPath: 'Old', kind: 'move', target, toPath: 'New' });
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** A mirror with a copy of `files`, whose clock can be moved on. */
async function mirrorOf(files: Record<string, FakeFile>) {
  const clock = { nowMs: NOW_MS };
  const [mirror, primary] = [await makeNewMirror({ nowMs: () => clock.nowMs }), new FakePrimary()];
  for (const [name, file] of Object.entries(files)) {
    primary.files.set(name, file);
  }
  expect(await checkOnce(mirror, primary)).toBeNull();
  return { clock, mirror, primary };
}

describe('a new mirror', () => {
  test('copies files from before the log began, then follows it', async () => {
    const [mirror, primary] = [await makeNewMirror(), new FakePrimary()];
    primary.folders.add('Trips').add('Trips/Empty');
    primary.files.set('Trips/beach.jpg', BEACH).set('forest.jpg', FOREST);

    expect(await checkOnce(mirror, primary)).toBeNull();
    const files = {
      'Trips/beach.jpg': BEACH.content,
      'forest.jpg': FOREST.content,
    };
    expect(await readLibrary(mirror)).toEqual(files);
    expect((await stat(path.join(mirror.folder, 'Trips/Empty'))).isDirectory()).toBe(true);

    primary.addFile('new.jpg', BEACH);
    expect(await checkOnce(mirror, primary)).toBeNull();
    expect(await readLibrary(mirror)).toEqual({ ...files, 'new.jpg': BEACH.content });
  });

  test('keeps a new file where another moved from, while it listed the primary', async () => {
    const [mirror, primary] = [await makeNewMirror(), new FakePrimary()];
    primary.addFile('photo.jpg', BEACH);
    primary.log({
      fromPath: 'photo.jpg',
      kind: 'move',
      target: targetOf(BEACH),
      toPath: 'Trips/photo.jpg',
    });
    primary.addFile('photo.jpg', FOREST);
    primary.files.set('Trips/photo.jpg', BEACH);
    // The listing already shows the move, which the log then has the mirror make again.
    primary.loggedBeforeListing = 1;

    expect(await checkOnce(mirror, primary)).toBeNull();
    expect(await checkOnce(mirror, primary)).toBeNull();
    expect(await readLibrary(mirror)).toEqual({
      'Trips/photo.jpg': BEACH.content,
      'photo.jpg': FOREST.content,
    });
    expect(findMirrorProgress(mirror.db).lastApplied?.sequence).toBe(3);
    expect(primary.byteRequests).toHaveLength(2);
  });
});

describe('a mirror the log can’t bring up to date', () => {
  test('compares again when the primary dropped entries it lacks', async () => {
    const [mirror, primary] = [await makeTestMirror(), new FakePrimary()];
    primary.addFile('beach.jpg', BEACH);
    primary.addFile('gone.jpg', LAKE);
    primary.failingPaths.set('gone.jpg', 500);
    await checkOnce(mirror, primary);
    expect(countMissingFiles(mirror.db)).toBe(1);

    primary.files.delete('gone.jpg');
    primary.log({ kind: 'delete', path: 'gone.jpg', target: targetOf(LAKE) });
    primary.addFile('forest.jpg', FOREST);
    primary.oldestSequence = 4;
    expect(await checkOnce(mirror, primary)).toBeNull();
    expect(await readLibrary(mirror)).toEqual({
      'beach.jpg': BEACH.content,
      'forest.jpg': FOREST.content,
    });
    // It doesn't go on asking for a file the primary no longer has.
    expect(countMissingFiles(mirror.db)).toBe(0);
    expect(findMirrorProgress(mirror.db).lastApplied?.sequence).toBe(4);
  });

  test('compares again when the log moves a folder it never had', async () => {
    const [mirror, primary] = [await makeTestMirror(), new FakePrimary()];
    primary.files.set('New/beach.jpg', BEACH);
    logFolderMove(primary, 1);

    expect(await checkOnce(mirror, primary)).toBeNull();
    expect(await readLibrary(mirror)).toEqual({ 'New/beach.jpg': BEACH.content });
  });

  test('starts over when a comparison was cut off', async () => {
    const [mirror, primary] = [await makeTestMirror(), new FakePrimary()];
    primary.files.set('New/beach.jpg', BEACH).set('New/forest.jpg', FOREST);
    primary.files.set('New/lake.jpg', LAKE);
    logFolderMove(primary, 3);
    primary.listingPagesLeft = 1;
    expect(await checkOnce(mirror, primary)).toMatchObject({ kind: 'failed' });
    primary.listingPagesLeft = Number.POSITIVE_INFINITY;

    // Without starting over, the first page's files would make the move look done.
    expect(await checkOnce(mirror, primary)).toBeNull();
    expect(Object.keys(await readLibrary(mirror)).toSorted()).toEqual([
      'New/beach.jpg',
      'New/forest.jpg',
      'New/lake.jpg',
    ]);
  });
});

describe('changes that never reached the log', () => {
  test('are found by the weekly comparison', async () => {
    const { clock, mirror, primary } = await mirrorOf({
      'Old/beach.jpg': BEACH,
      'forest.jpg': FOREST,
      'lake.jpg': LAKE,
    });
    primary.files.delete('Old/beach.jpg');
    primary.files.delete('forest.jpg');
    const cropped = { content: 'half a lake', modifiedTimeMs: LAKE.modifiedTimeMs + 1000 };
    primary.files.set('lake.jpg', cropped).set('new.jpg', BEACH);

    clock.nowMs += 6 * DAY_MS;
    expect(await checkOnce(mirror, primary)).toBeNull();
    expect(Object.keys(await readLibrary(mirror))).toHaveLength(3);

    clock.nowMs += DAY_MS;
    expect(await checkOnce(mirror, primary)).toBeNull();
    expect(await readLibrary(mirror)).toEqual({
      'lake.jpg': cropped.content,
      'new.jpg': BEACH.content,
    });
    expect(await readKeptFiles(mirror)).toEqual({
      'Old/beach.jpg': BEACH.content,
      'forest.jpg': FOREST.content,
      'lake.jpg': LAKE.content,
    });
  });

  test('keep what is in the Trash on both, and the names no library shows', async () => {
    const { clock, mirror, primary } = await mirrorOf({ '.prism-trash/beach.jpg': BEACH });
    await writeFile(path.join(mirror.folder, '.DS_Store'), 'Finder');
    clock.nowMs += 7 * DAY_MS;

    expect(await checkOnce(mirror, primary)).toBeNull();
    expect(Object.keys(await readLibrary(mirror)).toSorted()).toEqual([
      '.DS_Store',
      '.prism-trash/beach.jpg',
    ]);
  });
});

describe('a comparison that would lose many files', () => {
  const FILE_COUNT = MASS_CHANGE_FILE_LIMIT + 1;
  const names = Array.from({ length: FILE_COUNT }, (_file, index) => `Old/${index}.jpg`);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A mirror a week after its last comparison, with more files in `Old` than may go at once. */
  async function mirrorWithManyFiles() {
    const { clock, mirror, primary } = await mirrorOf({ 'beach.jpg': BEACH });
    await mkdir(path.join(mirror.folder, 'Old'));
    await Promise.all(names.map((name) => writeFile(path.join(mirror.folder, name), '')));
    clock.nowMs += 7 * DAY_MS;
    return { clock, mirror, primary };
  }

  test('waits for an owner before deleting them', async () => {
    const { mirror, primary } = await mirrorWithManyFiles();
    const puller = makeTestPuller(mirror, primary);
    await puller.underWay;
    expect(puller.problem).toEqual({
      fileCount: FILE_COUNT,
      kind: 'mass-delete',
      throughSequence: 0,
    });
    expect(Object.keys(await readLibrary(mirror))).toHaveLength(FILE_COUNT + 1);

    puller.approveMassChange(0);
    await puller.underWay;
    expect(puller.problem).toBeNull();
    expect(await readLibrary(mirror)).toEqual({ 'beach.jpg': BEACH.content });
    await puller.close();
  });

  test('isn’t confirmed by a go-ahead for a mass delete in the log', async () => {
    const { mirror, primary } = await mirrorWithManyFiles();
    const puller = makeTestPuller(mirror, primary);
    await puller.underWay;
    const target = { fileCount: FILE_COUNT, kind: 'folder' } as const;
    primary.log({ kind: 'delete', path: 'Trips', target });
    vi.advanceTimersToNextTimer();
    await puller.underWay;
    expect(puller.problem).toMatchObject({ kind: 'mass-delete', throughSequence: 1 });

    puller.approveMassChange(1);
    await puller.underWay;
    expect(puller.problem).toMatchObject({ kind: 'mass-delete', throughSequence: 0 });
    expect(Object.keys(await readLibrary(mirror))).toHaveLength(FILE_COUNT + 1);
    await puller.close();
  });

  test('waits for an owner before replacing them, and copies nothing meanwhile', async () => {
    const { clock, mirror, primary } = await mirrorWithManyFiles();
    for (const name of names) {
      primary.files.set(name, FOREST);
    }
    primary.byteRequests.length = 0;
    const puller = makeTestPuller(mirror, primary);
    await puller.underWay;
    expect(puller.problem).toMatchObject({ fileCount: FILE_COUNT, kind: 'mass-rewrite' });
    expect(primary.byteRequests).toEqual([]);

    // It takes a while to compare a large library, so it doesn't at every check.
    primary.listingPagesLeft = 0;
    vi.advanceTimersToNextTimer();
    await puller.underWay;
    expect(puller.problem).toMatchObject({ kind: 'mass-rewrite' });
    clock.nowMs += 6 * 60 * 60 * 1000;
    vi.advanceTimersToNextTimer();
    await puller.underWay;
    expect(puller.problem).toEqual({ kind: 'failed', message: 'The connection was cut off.' });
    await puller.close();
  });
});
