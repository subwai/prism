import { FolderStates } from '#photos/worker/indexer/folder-states';
import type { FolderRead } from '#photos/worker/indexer/index-run';
import {
  type LaneOwner,
  type LaneProgress,
  LibraryWalker,
} from '#photos/worker/indexer/library-walker';
import { WalkLane } from '#photos/worker/indexer/walk-lane';
import type { FolderTimes } from '@prism/catalog';
import { expect, test } from 'vitest';

const TIMES: FolderTimes = { changedMs: 1, inode: '7', modifiedMs: 1 };

/** A walker over folders each to check, whose reads finish when `release` says. */
function walkerOf(ids: string[], subfolders: Record<string, string[]> = {}) {
  const states = new FolderStates();
  states.add(
    ids.map((folderId) => ({ folderId, readMs: 1, times: TIMES })),
    () => ({ kind: 'to check' }),
  );
  const order: string[] = [];
  const walker = new LibraryWalker({
    isUnchanged: (folderId) => {
      order.push(folderId);
      return Promise.resolve(true);
    },
    read: (folderId): Promise<FolderRead> => {
      order.push(`read ${folderId}`);
      states.markRead(folderId, TIMES, 5);
      const found = subfolders[folderId] ?? [];
      return Promise.resolve({ error: null, errors: [], missing: false, subfolders: found });
    },
    signal: new AbortController().signal,
    states,
  });
  return { order, states, walker };
}

/** A lane owner that notes how its lane ended. */
function ownerOf(holds: (id: string) => boolean = () => true) {
  const ended = Promise.withResolvers<{ complete: boolean; progress: LaneProgress }>();
  const owner: LaneOwner = {
    checkedAt: () => ({ ms: 5 }),
    drained: () => Promise.resolve([]),
    ended: (complete, progress) => ended.resolve({ complete, progress }),
    fullRead: false,
    holds,
    looked: () => null,
  };
  return { ended: ended.promise, owner };
}

test("a front lane's folders go before the library lane's that wait", async () => {
  // More than the walker hands the scheduler at once, so some wait.
  const many = Array.from({ length: 20 }, (_none, at) => `L${String(at).padStart(2, '0')}`);
  const { order, walker } = walkerOf([...many, 'F1', 'F2']);
  const library = ownerOf();
  const front = ownerOf();
  walker.setLibraryLane(new WalkLane(many), library.owner);
  walker.addFrontLane(new WalkLane(['F1', 'F2']), front.owner, new AbortController().signal);
  await Promise.all([library.ended, front.ended]);
  expect(order.slice(16, 18)).toEqual(['F1', 'F2']);
  expect(order.slice(18)).toEqual(['L16', 'L17', 'L18', 'L19']);
});

test('a folder two lanes hold is looked at once, and each lane counts it', async () => {
  const { order, walker } = walkerOf(['A', 'B']);
  const library = ownerOf();
  const front = ownerOf();
  walker.setLibraryLane(new WalkLane(['A', 'B']), library.owner);
  walker.addFrontLane(new WalkLane(['A']), front.owner, new AbortController().signal);
  const [libraryEnd, frontEnd] = await Promise.all([library.ended, front.ended]);
  expect(order).toEqual(['A', 'B']);
  expect(frontEnd).toEqual({ complete: true, progress: { found: 1, looked: 1 } });
  expect(libraryEnd).toEqual({ complete: true, progress: { found: 2, looked: 2 } });
});

test('a folder a read finds goes to each lane that holds it', async () => {
  const { order, states, walker } = walkerOf(['Trips', 'Album'], { Trips: ['Trips/Beach'] });
  states.markToRead(['Trips']);
  const front = ownerOf((id) => id.startsWith('Trips'));
  walker.addFrontLane(new WalkLane(['Trips']), front.owner, new AbortController().signal);
  expect(await front.ended).toMatchObject({ progress: { found: 2, looked: 2 } });
  expect(order).toEqual(['read Trips', 'read Trips/Beach']);
});

test('a lane whose signal aborts ends, not complete, and the others go on', async () => {
  const { walker } = walkerOf(['A', 'B']);
  const stop = new AbortController();
  stop.abort();
  const front = ownerOf();
  const library = ownerOf();
  walker.addFrontLane(new WalkLane(['A']), front.owner, stop.signal);
  walker.setLibraryLane(new WalkLane(['A', 'B']), library.owner);
  expect(await front.ended).toMatchObject({ complete: false });
  expect(await library.ended).toMatchObject({ complete: true });
});

test('a lane asks its owner for more as it runs dry, and walks what it is given', async () => {
  const { order, walker } = walkerOf(['A', 'B']);
  let asked = 0;
  const { ended, owner } = ownerOf();
  owner.drained = () => {
    asked += 1;
    return Promise.resolve(asked === 1 ? ['B'] : []);
  };
  walker.setLibraryLane(new WalkLane(['A']), owner);
  await ended;
  expect(order).toEqual(['A', 'B']);
  expect(asked).toBe(2);
});

test('the walk shown is the library lane while there is one, else the front lanes together', () => {
  const { walker } = walkerOf(['A', 'B', 'C']);
  expect(walker.progress()).toBeNull();
  const stop = new AbortController();
  walker.addFrontLane(new WalkLane(['A']), ownerOf().owner, stop.signal);
  walker.addFrontLane(new WalkLane(['B']), ownerOf().owner, stop.signal);
  expect(walker.progress()).toMatchObject({ found: 2 });
  walker.setLibraryLane(new WalkLane(['A', 'B', 'C']), ownerOf().owner);
  expect(walker.progress()).toMatchObject({ found: 3 });
  stop.abort();
});
