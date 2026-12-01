import { FolderStates } from '#photos/worker/indexer/folder-states';
import type { FolderRead } from '#photos/worker/indexer/index-run';
import { LibraryPasses } from '#photos/worker/indexer/library-passes';
import { LibraryWalker } from '#photos/worker/indexer/library-walker';
import type { Scheduler } from '#photos/worker/scheduler/scheduler';
import type { Catalog, CatalogWrite, FolderTimes, FullReads } from '@prism/catalog';
import { expect, test } from 'vitest';

const TIMES: FolderTimes = { changedMs: 1, inode: '7', modifiedMs: 1 };
const NOW = 100;

/** The folders of a small library, each with its subfolders. */
const TREE: Record<string, string[]> = {
  '.': ['Album', 'Trips'],
  Album: [],
  Trips: ['Trips/Beach'],
  'Trips/Beach': [],
};

interface WalkerOptions {
  /** The folders the catalog knows, each with when its last complete read began. */
  known?: Record<string, number>;
  /** The folders whose times moved since the catalog read them. */
  changed?: string[];
  fullReads?: FullReads;
  /** Called as each read starts. */
  onRead?: (folderId: string) => void;
  /** Folders whose reads fail. */
  failing?: string[];
  /** Folders whose looks at their times answer only once the promise given settles. */
  slow?: Record<string, Promise<null>>;
}

/**
 * The passes of a walker over `TREE`, with a catalog, a disk and a scheduler that note what they
 * are asked.
 */
function passesOf({
  known = { '.': 1, Album: 1, Trips: 1, 'Trips/Beach': 1 },
  changed = [],
  fullReads = { lastMs: NOW, startedMs: null },
  onRead,
  failing = [],
  slow = {},
}: WalkerOptions = {}) {
  const states = new FolderStates();
  const looked: string[] = [];
  const read: string[] = [];
  const writes: CatalogWrite['kind'][] = [];
  const paused: boolean[] = [];
  const catalog = {
    call: (method: string) =>
      Promise.resolve(
        method === 'fullReads'
          ? fullReads
          : Object.entries(known).map(([folderId, readMs]) => ({ folderId, readMs, times: TIMES })),
      ),
    committed: () => Promise.resolve(),
    write: (write: CatalogWrite) => writes.push(write.kind),
  } as unknown as Catalog;
  const scheduler = {
    setPaused: (_reason: string, isPaused: boolean) => paused.push(isPaused),
  } as unknown as Scheduler;
  const { signal } = new AbortController();
  const walker = new LibraryWalker({
    isUnchanged: async (folderId) => {
      looked.push(folderId);
      await slow[folderId];
      return !changed.includes(folderId);
    },
    read: (folderId): Promise<FolderRead> => {
      onRead?.(folderId);
      read.push(folderId);
      if (failing.includes(folderId)) {
        const failure = { error: 'EACCES', errors: [], missing: false, subfolders: [] };
        states.markFailed(folderId, failure);
        return Promise.resolve(failure);
      }
      states.markRead(folderId, TIMES, NOW);
      const subfolders = TREE[folderId] ?? [];
      return Promise.resolve({ error: null, errors: [], missing: false, subfolders });
    },
    signal,
    states,
  });
  const counts: number[] = [];
  walker.onProgress(() => counts.push(walker.progress()?.looked ?? 0));
  const passes = new LibraryPasses({ catalog, now: () => NOW, scheduler, signal, states, walker });
  return { counts, looked, passes, paused, read, states, writes };
}

test("a check looks at each folder's times, and reads its own folder and those that changed", async () => {
  const { looked, paused, read, passes } = passesOf({ changed: ['Trips'] });
  await passes.checkEveryFolder();
  expect(looked.toSorted()).toEqual(['Album', 'Trips', 'Trips/Beach']);
  expect(read.toSorted()).toEqual(['.', 'Trips']);
  expect(paused).toEqual([true, false]);
  expect(passes.lastCheck()).toMatchObject({
    complete: true,
    found: 4,
    fullRead: false,
    looked: 4,
  });
});

test('a folder a read finds that the catalog did not know is read without a look at its times', async () => {
  const { looked, read, passes } = passesOf({
    changed: ['Trips'],
    known: { '.': 1, Album: 1, Trips: 1 },
  });
  await passes.checkEveryFolder();
  expect(looked).not.toContain('Trips/Beach');
  expect(read).toContain('Trips/Beach');
});

test('a second check this session leaves the folders the first looked at', async () => {
  const { looked, read, passes } = passesOf();
  await passes.checkEveryFolder();
  looked.length = 0;
  read.length = 0;
  await passes.checkEveryFolder();
  expect(looked).toEqual([]);
  expect(read).toEqual(['.']);
});

test('reading the library again during a check turns it into a full read, with one count that only goes up', async () => {
  let reading: Promise<void> | undefined;
  const asked = { readAgain: () => Promise.resolve() };
  const result = passesOf({
    onRead: (folderId) => {
      if (folderId === '.') {
        reading ??= asked.readAgain();
      }
    },
  });
  asked.readAgain = () => result.passes.readEveryFolder();
  await result.passes.checkEveryFolder();
  await reading;
  // Every folder is read in full once, the library's own folder included, read as it was asked.
  expect(result.read.toSorted()).toEqual(['.', 'Album', 'Trips', 'Trips/Beach']);
  expect(result.looked).toEqual([]);
  expect(result.writes).toEqual(['startFullRead', 'finishFullRead']);
  expect(result.paused.at(-1)).toBe(false);
  // The full read's count starts from nothing and only goes up.
  const fullReadCounts = result.counts.slice(result.counts.lastIndexOf(0));
  expect(fullReadCounts).toEqual(fullReadCounts.toSorted((one, other) => one - other));
  expect(result.passes.lastCheck()).toMatchObject({ complete: true, fullRead: true, looked: 4 });
});

test('a full read is asked for once however often, and a check asked meanwhile joins it', async () => {
  const { read, passes } = passesOf();
  const reading = passes.readEveryFolder();
  expect(passes.readEveryFolder()).toBe(reading);
  expect(passes.checkEveryFolder()).toBe(reading);
  await reading;
  expect(read.toSorted()).toEqual(['.', 'Album', 'Trips', 'Trips/Beach']);
});

test('a full read the library closed during is taken up, leaving the folders read since it began', async () => {
  const { looked, read, passes, writes } = passesOf({
    fullReads: { lastMs: null, startedMs: 50 },
    known: { '.': 60, Album: 10, Trips: 60, 'Trips/Beach': 10 },
  });
  await passes.checkEveryFolder();
  expect(looked).toEqual([]);
  expect(read.toSorted()).toEqual(['Album', 'Trips/Beach']);
  expect(writes).toEqual(['startFullRead', 'finishFullRead']);
});

test("the share's return looks again at every folder, those read or checked this session too", async () => {
  const { looked, read, passes } = passesOf({ changed: ['Album'] });
  await passes.checkEveryFolder();
  looked.length = 0;
  read.length = 0;
  await passes.checkEveryFolderAgain();
  expect(looked.toSorted()).toEqual(['Album', 'Trips', 'Trips/Beach']);
  expect(read.toSorted()).toEqual(['.', 'Album']);
});

test('nothing inside a library whose own folder cannot be read is looked at', async () => {
  const { looked, read, passes } = passesOf({ failing: ['.'] });
  await passes.checkEveryFolder();
  expect(read).toEqual(['.']);
  expect(looked).toEqual([]);
  expect(passes.lastCheck()).toMatchObject({ complete: false });
});

test('folders a pass finds unchanged count as fresh while it runs, and as checked when it ended', async () => {
  const beach = Promise.withResolvers<null>();
  const { passes, states } = passesOf({ slow: { 'Trips/Beach': beach.promise } });
  const checking = passes.checkEveryFolder();
  await expect
    .poll(() => states.stateOf('Album'))
    .toEqual({ checkedAt: { ms: null }, kind: 'checked' });
  beach.resolve(null);
  await checking;
  expect(states.stateOf('Album')).toEqual({ checkedAt: { ms: NOW }, kind: 'checked' });
  expect(states.stateOf('Trips/Beach')).toEqual({ checkedAt: { ms: NOW }, kind: 'checked' });
});
