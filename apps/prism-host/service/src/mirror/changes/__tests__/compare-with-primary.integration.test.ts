import { type FakeFile, FakePrimary, owner, targetOf } from '#mirror/__tests__/fake-primary';
import {
  checkOnce,
  DAY_MS,
  makeMirrorOf,
  makeNewMirror,
  makeTestMirror,
  MIRROR_KEY,
  readKeptFiles,
  readLibrary,
} from '#mirror/__tests__/test-mirror';
import { signOwnersPromotionRecord } from '#operations/__tests__/test-operations';
import { findMirrorProgress } from '#repositories/mirror-progress';
import { countMissingFiles } from '#repositories/missing-files';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

const BEACH: FakeFile = { content: 'a photo of a beach', modifiedTimeMs: 1_700_000_000_123 };
const FOREST: FakeFile = { content: 'a photo of a forest', modifiedTimeMs: 1_700_000_100_000 };
const LAKE: FakeFile = { content: 'a photo of a lake', modifiedTimeMs: 1_700_000_200_000 };

/** Logs that the folder `Old`, with `fileCount` files, is now `New`. */
function logFolderMove(primary: FakePrimary, fileCount: number): void {
  const target = { fileCount, kind: 'folder' } as const;
  primary.log({ fromPath: 'Old', kind: 'move', target, toPath: 'New' });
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

  test.each([
    { name: 'skips a number', nextEntry: (texts: string[]) => texts[2] },
    { name: 'repeats one', nextEntry: (texts: string[]) => texts[0] },
    { name: 'is damaged', nextEntry: () => '{"formatVersion":2}' },
  ])('compares when the next entry $name, and then follows the log', async ({ nextEntry }) => {
    const [mirror, primary] = [await makeTestMirror(), new FakePrimary()];
    primary.addFile('beach.jpg', BEACH);
    await checkOnce(mirror, primary);
    primary.addFile('forest.jpg', FOREST);
    primary.addFile('lake.jpg', LAKE);
    primary.entryTexts[1] = nextEntry(primary.entryTexts) ?? '';

    expect(await checkOnce(mirror, primary)).toBeNull();
    expect(findMirrorProgress(mirror.db).lastApplied?.sequence).toBe(3);
    primary.log({ kind: 'delete', path: 'beach.jpg', target: targetOf(BEACH) });
    primary.files.delete('beach.jpg');
    expect(await checkOnce(mirror, primary)).toBeNull();
    expect(await readLibrary(mirror)).toEqual({
      'forest.jpg': FOREST.content,
      'lake.jpg': LAKE.content,
    });
  });

  test('compares when the primary’s log ends before the mirror’s last entry', async () => {
    const [mirror, primary] = [await makeTestMirror(), new FakePrimary()];
    primary.addFile('beach.jpg', BEACH);
    primary.addFile('forest.jpg', FOREST);
    await checkOnce(mirror, primary);

    // Such as when the primary's own database came back from a backup.
    const restored = new FakePrimary();
    restored.records = primary.records;
    restored.addFile('lake.jpg', LAKE);
    expect(await checkOnce(mirror, restored)).toBeNull();
    expect(await readLibrary(mirror)).toEqual({ 'lake.jpg': LAKE.content });
    expect(findMirrorProgress(mirror.db).lastApplied?.sequence).toBe(1);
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
    const { clock, mirror, primary } = await makeMirrorOf({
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
    const { clock, mirror, primary } = await makeMirrorOf({ '.prism-trash/beach.jpg': BEACH });
    await writeFile(path.join(mirror.folder, '.DS_Store'), 'Finder');
    await mkdir(path.join(mirror.folder, 'lost+found'));
    await writeFile(path.join(mirror.folder, 'lost+found/1'), 'the disk’s own');
    clock.nowMs += 7 * DAY_MS;

    expect(await checkOnce(mirror, primary)).toBeNull();
    expect(Object.keys(await readLibrary(mirror)).toSorted()).toEqual([
      '.DS_Store',
      '.prism-trash/beach.jpg',
      'lost+found/1',
    ]);
  });

  test('matches a promoted mirror that had not got as far, keeping what it had', async () => {
    const [mirror, primary] = [await makeTestMirror(), new FakePrimary()];
    const promoted = new FakePrimary();
    promoted.peerFingerprint = MIRROR_KEY;
    for (const host of [primary, promoted]) {
      host.addFile('beach.jpg', BEACH);
    }
    const previous = primary.records.at(-1);
    if (!previous) {
      throw new Error('The primary has no record.');
    }
    promoted.records = [
      ...primary.records,
      signOwnersPromotionRecord({
        continuesAfter: primary.logEnd,
        hostKey: MIRROR_KEY,
        owner,
        previous,
      }),
    ];
    promoted.epoch = 2;
    primary.addFile('forest.jpg', FOREST);
    await checkOnce(mirror, primary);

    promoted.addFile('lake.jpg', LAKE);
    expect(await checkOnce(mirror, promoted)).toBeNull();
    expect(await readLibrary(mirror)).toEqual({
      'beach.jpg': BEACH.content,
      'lake.jpg': LAKE.content,
    });
    expect(await readKeptFiles(mirror)).toEqual({ 'forest.jpg': FOREST.content });
    expect(findMirrorProgress(mirror.db).lastApplied).toMatchObject({ epoch: 2, sequence: 2 });
  });
});
