import type { FakeFile, FakePrimary } from '#mirror/__tests__/fake-primary';
import { makeMirrorOf, readKeptFiles, readLibrary } from '#mirror/__tests__/test-mirror';
import { compareWithPrimary } from '#mirror/changes/compare-with-primary';
import { countLeftoverFiles } from '#mirror/changes/leftovers';
import type { Mirror } from '#mirror/mirror';
import type { MirrorProblem } from '#mirror/mirror-problem';
import { isThere } from '@prism/library';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

const BEACH: FakeFile = { content: 'a photo of a beach', modifiedTimeMs: 1_700_000_000_123 };
const FOREST: FakeFile = { content: 'a photo of a forest', modifiedTimeMs: 1_700_000_100_000 };

function compare(
  mirror: Mirror,
  primary: FakePrimary,
  options: { approvedKind?: MirrorProblem['kind'] | null; massChangeLimit?: number } = {},
) {
  primary.gonePathRequests.length = 0;
  return compareWithPrimary(mirror, {
    approvedKind: options.approvedKind ?? null,
    client: primary.connect(),
    massChangeLimit: options.massChangeLimit,
    mayHaveRoundedTimes: false,
    signal: new AbortController().signal,
  });
}

describe('mirror leftover comparison walk', () => {
  test('walks and queries /gone-paths only once when there are no leftovers', async () => {
    const { mirror, primary } = await makeMirrorOf({
      'Trips/beach.jpg': BEACH,
      'forest.jpg': FOREST,
    });

    expect(await compare(mirror, primary)).toBeNull();
    expect(await readLibrary(mirror)).toEqual({
      'Trips/beach.jpg': BEACH.content,
      'forest.jpg': FOREST.content,
    });
    expect(await readKeptFiles(mirror)).toEqual({});
    expect(primary.gonePathRequests.flat().toSorted()).toEqual([
      'Trips',
      'Trips/beach.jpg',
      'forest.jpg',
    ]);
  });

  test('removes leftovers up to the limit in a single walk, including empty folders', async () => {
    const { mirror, primary } = await makeMirrorOf({ 'beach.jpg': BEACH });
    await writeFile(path.join(mirror.folder, 'old.jpg'), 'stale file');
    await mkdir(path.join(mirror.folder, 'OldFolder'));
    await writeFile(path.join(mirror.folder, 'OldFolder/extra.jpg'), 'stale inside folder');
    await mkdir(path.join(mirror.folder, 'EmptyOld/NestedEmpty'), { recursive: true });

    expect(await compare(mirror, primary, { massChangeLimit: 3 })).toBeNull();
    expect(await readLibrary(mirror)).toEqual({ 'beach.jpg': BEACH.content });
    expect(await isThere(path.join(mirror.folder, 'EmptyOld'))).toBe(false);
    expect(await readKeptFiles(mirror)).toEqual({
      'OldFolder/extra.jpg': 'stale inside folder',
      'old.jpg': 'stale file',
    });
    // Every top-level entry is checked once; gone folders are not descended into or walked twice.
    expect(primary.gonePathRequests.flat().toSorted()).toEqual([
      'EmptyOld',
      'OldFolder',
      'beach.jpg',
      'old.jpg',
    ]);
  });

  test('removes empty leftover folders in a single walk even when fileCount is zero', async () => {
    const { mirror, primary } = await makeMirrorOf({ 'beach.jpg': BEACH });
    await mkdir(path.join(mirror.folder, 'EmptyOld/Sub'), { recursive: true });

    expect(await compare(mirror, primary, { massChangeLimit: 5 })).toBeNull();
    expect(await isThere(path.join(mirror.folder, 'EmptyOld'))).toBe(false);
    expect(await readLibrary(mirror)).toEqual({ 'beach.jpg': BEACH.content });
    expect(primary.gonePathRequests.flat().toSorted()).toEqual(['EmptyOld', 'beach.jpg']);
  });

  test('stops collecting past the limit and streams removal when approved', async () => {
    const { mirror, primary } = await makeMirrorOf({ 'beach.jpg': BEACH });
    await Promise.all(
      ['0.jpg', '1.jpg', '2.jpg', '3.jpg'].map((name) =>
        writeFile(path.join(mirror.folder, name), `stale ${name}`),
      ),
    );

    primary.gonePathRequests.length = 0;
    const counted = await countLeftoverFiles(mirror, {
      client: primary.connect(),
      maxCollectedPaths: 2,
      signal: new AbortController().signal,
    });
    expect(counted).toEqual({ fileCount: 4, kind: 'counted', paths: null });

    expect(await compare(mirror, primary, { massChangeLimit: 2 })).toEqual({
      fileCount: 4,
      kind: 'mass-delete',
      throughSequence: 0,
    });
    expect(primary.gonePathRequests).toHaveLength(1);
    expect(Object.keys(await readLibrary(mirror))).toHaveLength(5);

    expect(
      await compare(mirror, primary, { approvedKind: 'mass-delete', massChangeLimit: 2 }),
    ).toBeNull();
    expect(await readLibrary(mirror)).toEqual({ 'beach.jpg': BEACH.content });
    expect(await readKeptFiles(mirror)).toEqual({
      '0.jpg': 'stale 0.jpg',
      '1.jpg': 'stale 1.jpg',
      '2.jpg': 'stale 2.jpg',
      '3.jpg': 'stale 3.jpg',
    });
    // One pass to count and check readability, then a bounded streaming pass to remove.
    expect(primary.gonePathRequests).toHaveLength(2);
  });

  test('falls back to streaming when empty leftover folders alone exceed the cap', async () => {
    const { mirror, primary } = await makeMirrorOf({ 'beach.jpg': BEACH });
    const emptyFolders = ['Empty0', 'Empty1', 'Empty2'];
    await Promise.all(emptyFolders.map((name) => mkdir(path.join(mirror.folder, name))));

    expect(await compare(mirror, primary, { massChangeLimit: 2 })).toBeNull();
    expect(
      await Promise.all(emptyFolders.map((folder) => isThere(path.join(mirror.folder, folder)))),
    ).toEqual([false, false, false]);
    expect(await readLibrary(mirror)).toEqual({ 'beach.jpg': BEACH.content });
    expect(primary.gonePathRequests).toHaveLength(2);
  });

  test('removes a single approved leftover folder with many files in one walk', async () => {
    const { mirror, primary } = await makeMirrorOf({ 'beach.jpg': BEACH });
    await mkdir(path.join(mirror.folder, 'Old'));
    await Promise.all(
      ['0.jpg', '1.jpg', '2.jpg'].map((name) =>
        writeFile(path.join(mirror.folder, 'Old', name), `stale ${name}`),
      ),
    );

    expect(
      await compare(mirror, primary, { approvedKind: 'mass-delete', massChangeLimit: 2 }),
    ).toBeNull();
    expect(await readLibrary(mirror)).toEqual({ 'beach.jpg': BEACH.content });
    expect(primary.gonePathRequests.flat().toSorted()).toEqual(['Old', 'beach.jpg']);
  });
});
