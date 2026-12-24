import type { FakeFile } from '#mirror/__tests__/fake-primary';
import {
  checkOnce,
  DAY_MS,
  makeMirrorOf,
  makeTestPuller,
  readLibrary,
} from '#mirror/__tests__/test-mirror';
import { MASS_CHANGE_FILE_LIMIT } from '@prism/sync';
import { chmod, mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';

const BEACH: FakeFile = { content: 'a photo of a beach', modifiedTimeMs: 1_700_000_000_123 };
const FOREST: FakeFile = { content: 'a photo of a forest', modifiedTimeMs: 1_700_000_100_000 };

// Windows keeps no read permission in a folder's mode.
test.skipIf(process.platform === 'win32')(
  'a folder the primary lacks stays while the mirror can’t read all of it',
  async () => {
    const { clock, mirror, primary } = await makeMirrorOf({ 'beach.jpg': BEACH });
    const locked = path.join(mirror.folder, 'Old/Locked');
    await mkdir(locked, { recursive: true });
    await writeFile(path.join(mirror.folder, 'gone.jpg'), '');
    await chmod(locked, 0o000);
    onTestFinished(() => chmod(locked, 0o755));
    clock.nowMs += 7 * DAY_MS;

    expect(await checkOnce(mirror, primary)).toEqual({
      kind: 'unreadable-folder',
      path: 'Old/Locked',
    });
    expect((await stat(locked)).isDirectory()).toBe(true);
    expect((await stat(path.join(mirror.folder, 'gone.jpg'))).isFile()).toBe(true);
  },
);

describe('a comparison that would lose many files', () => {
  const TEST_MASS_CHANGE_LIMIT = 2;
  const FILE_COUNT = TEST_MASS_CHANGE_LIMIT + 1;
  const names = Array.from({ length: FILE_COUNT }, (_file, index) => `Old/${index}.jpg`);
  const makePuller = (
    ...args: [Parameters<typeof makeTestPuller>[0], Parameters<typeof makeTestPuller>[1]]
  ) => makeTestPuller(args[0], args[1], () => null, { massChangeLimit: TEST_MASS_CHANGE_LIMIT });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A mirror a week after its last comparison, with more files in `Old` than may go at once. */
  async function mirrorWithManyFiles() {
    const { clock, mirror, primary } = await makeMirrorOf({ 'beach.jpg': BEACH });
    await mkdir(path.join(mirror.folder, 'Old'));
    await Promise.all(names.map((name) => writeFile(path.join(mirror.folder, name), '')));
    clock.nowMs += 7 * DAY_MS;
    return { clock, mirror, primary };
  }

  test('waits for an owner before deleting them', async () => {
    const { mirror, primary } = await mirrorWithManyFiles();
    const puller = makePuller(mirror, primary);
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

  test('asks again before replacing many files, once deleting others was confirmed', async () => {
    const { mirror, primary } = await mirrorWithManyFiles();
    await mkdir(path.join(mirror.folder, 'Extra'));
    await Promise.all(
      names.map((name) => writeFile(path.join(mirror.folder, name.replace('Old', 'Extra')), '')),
    );
    for (const name of names) {
      primary.files.set(name, FOREST);
    }
    primary.byteRequests.length = 0;
    const puller = makePuller(mirror, primary);
    await puller.underWay;
    expect(puller.problem).toMatchObject({ fileCount: FILE_COUNT, kind: 'mass-delete' });

    puller.approveMassChange(0);
    await puller.underWay;
    expect(puller.problem).toMatchObject({ fileCount: FILE_COUNT, kind: 'mass-rewrite' });
    expect(primary.byteRequests).toEqual([]);
    expect(Object.keys(await readLibrary(mirror))).toHaveLength(FILE_COUNT + 1);
    await puller.close();
  });

  test('isn’t confirmed by a go-ahead for a mass delete in the log', async () => {
    const { mirror, primary } = await mirrorWithManyFiles();
    const puller = makePuller(mirror, primary);
    await puller.underWay;
    const target = { fileCount: MASS_CHANGE_FILE_LIMIT + 1, kind: 'folder' } as const;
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
    const puller = makePuller(mirror, primary);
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
