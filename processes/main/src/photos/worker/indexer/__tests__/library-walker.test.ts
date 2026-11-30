import { FolderStates } from '#photos/worker/indexer/folder-states';
import type { FolderRead } from '#photos/worker/indexer/index-run';
import { LibraryWalker } from '#photos/worker/indexer/library-walker';
import { trackWalks } from '#photos/worker/indexer/walks';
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
}

/** A walker over `TREE` with a catalog, a disk and a scheduler that note what they are asked. */
function walkerOf({
  known = { '.': 1, Album: 1, Trips: 1, 'Trips/Beach': 1 },
  changed = [],
  fullReads = { lastMs: NOW, startedMs: null },
  onRead,
  failing = [],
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
  const walks = trackWalks();
  const counts: number[] = [];
  walks.onChange(() => counts.push(...walks.list().map((walk) => walk.looked)));
  const walker = new LibraryWalker({
    catalog,
    isUnchanged: (folderId) => {
      looked.push(folderId);
      return Promise.resolve(!changed.includes(folderId));
    },
    now: () => NOW,
    read: (folderId): Promise<FolderRead> => {
      onRead?.(folderId);
      read.push(folderId);
      if (failing.includes(folderId)) {
        const failure = { error: 'EACCES', errors: [], missing: false, subfolders: [] };
        states.markFailed(folderId, failure);
        return Promise.resolve(failure);
      }
      states.markRead(folderId, TIMES, NOW);
      return Promise.resolve({
        error: null,
        errors: [],
        missing: false,
        subfolders: TREE[folderId] ?? [],
      });
    },
    scheduler,
    signal: new AbortController().signal,
    states,
    walks,
  });
  return { counts, looked, paused, read, states, walker, writes };
}

test("a check looks at each folder's times, and reads its own folder and those that changed", async () => {
  const { looked, paused, read, walker } = walkerOf({ changed: ['Trips'] });
  await walker.checkEveryFolder();
  expect(looked.toSorted()).toEqual(['Album', 'Trips', 'Trips/Beach']);
  expect(read.toSorted()).toEqual(['.', 'Trips']);
  expect(paused).toEqual([true, false]);
  expect(walker.lastCheck()).toMatchObject({
    complete: true,
    found: 4,
    fullRead: false,
    looked: 4,
  });
});

test('a folder a read finds that the catalog did not know is read without a look at its times', async () => {
  const { looked, read, walker } = walkerOf({
    changed: ['Trips'],
    known: { '.': 1, Album: 1, Trips: 1 },
  });
  await walker.checkEveryFolder();
  expect(looked).not.toContain('Trips/Beach');
  expect(read).toContain('Trips/Beach');
});

test('a second check this session leaves the folders the first looked at', async () => {
  const { looked, read, walker } = walkerOf();
  await walker.checkEveryFolder();
  looked.length = 0;
  read.length = 0;
  await walker.checkEveryFolder();
  expect(looked).toEqual([]);
  expect(read).toEqual(['.']);
});

test('reading the library again during a check turns it into a full read, with one count that only goes up', async () => {
  let reading: Promise<void> | undefined;
  const asked = { readAgain: () => Promise.resolve() };
  const result = walkerOf({
    onRead: (folderId) => {
      if (folderId === '.') {
        reading ??= asked.readAgain();
      }
    },
  });
  asked.readAgain = () => result.walker.readEveryFolder();
  await result.walker.checkEveryFolder();
  await reading;
  expect(result.read.toSorted()).toEqual(['.', '.', 'Album', 'Trips', 'Trips/Beach']);
  expect(result.looked).toEqual([]);
  expect(result.writes).toEqual(['startFullRead', 'finishFullRead']);
  expect(result.paused.at(-1)).toBe(false);
  // The full read's count starts from nothing and only goes up.
  const fullReadCounts = result.counts.slice(result.counts.lastIndexOf(0));
  expect(fullReadCounts).toEqual(fullReadCounts.toSorted((one, other) => one - other));
  expect(result.walker.lastCheck()).toMatchObject({ complete: true, fullRead: true, looked: 4 });
});

test('a full read is asked for once however often, and a check asked meanwhile joins it', async () => {
  const { read, walker } = walkerOf();
  const reading = walker.readEveryFolder();
  expect(walker.readEveryFolder()).toBe(reading);
  expect(walker.checkEveryFolder()).toBe(reading);
  await reading;
  expect(read.toSorted()).toEqual(['.', 'Album', 'Trips', 'Trips/Beach']);
});

test('a full read the library closed during is taken up, leaving the folders read since it began', async () => {
  const { looked, read, walker, writes } = walkerOf({
    fullReads: { lastMs: null, startedMs: 50 },
    known: { '.': 60, Album: 10, Trips: 60, 'Trips/Beach': 10 },
  });
  await walker.checkEveryFolder();
  expect(looked).toEqual([]);
  expect(read.toSorted()).toEqual(['Album', 'Trips/Beach']);
  expect(writes).toEqual(['startFullRead', 'finishFullRead']);
});

test("the share's return looks again at every folder, those read or checked this session too", async () => {
  const { looked, read, walker } = walkerOf({ changed: ['Album'] });
  await walker.checkEveryFolder();
  looked.length = 0;
  read.length = 0;
  await walker.checkEveryFolderAgain();
  expect(looked.toSorted()).toEqual(['Album', 'Trips', 'Trips/Beach']);
  expect(read.toSorted()).toEqual(['.', 'Album']);
});

test('nothing inside a library whose own folder cannot be read is looked at', async () => {
  const { looked, read, walker } = walkerOf({ failing: ['.'] });
  await walker.checkEveryFolder();
  expect(read).toEqual(['.']);
  expect(looked).toEqual([]);
  expect(walker.lastCheck()).toMatchObject({ complete: false });
});
