import { Share, type ShareReading } from '#disk/share/share';
import { type FolderTreeWatch, type PathChanges, watchFolder } from '#disk/watcher';
import { PRISM_TRASH } from '@prism/media';
import { beforeEach, expect, onTestFinished, test, vi } from 'vitest';

// What the watcher reports, and when, with a fake of the system's watch that each test tells of
// changes, and fake timers for the wait that gathers changes into one report. The system's own
// watch of a real folder is checked in `watcher.integration.test.ts`.

/** How long the watcher gathers changes before it reports them. */
const BATCH_MS = 250;

beforeEach(() => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
});

/** A fake of the system's watch of a folder, which a test tells of changes, or makes fail. */
class FakeWatch implements FolderTreeWatch {
  isClosed = false;
  #errorListener: ((error: Error) => void) | undefined;

  constructor(readonly changed: (relativePath: string | null) => void) {}

  close() {
    this.isClosed = true;
  }

  onError(listener: (error: Error) => void) {
    this.#errorListener = listener;
  }

  fail() {
    this.#errorListener?.(new Error('The watched folder is gone.'));
  }
}

/**
 * Watches a library folder with fake watches, and returns what it reports, each watch it started,
 * and how to set what the share's next check finds at the library's folder: a folder's device and
 * inode, `null` for nothing there, or a check that gave up.
 */
function watched({ folderThere = true } = {}) {
  const reports: PathChanges[] = [];
  const watches: FakeWatch[] = [];
  const library = { folderThere };
  let reading: ShareReading = { folderAtRoot: 'disk:1', state: 'online' };
  const share = new Share(() => Promise.resolve(reading));
  const controller = new AbortController();
  onTestFinished(() => controller.abort());
  watchFolder({
    report: (changes) => reports.push(changes),
    root: '/Photos',
    share,
    signal: controller.signal,
    startWatch: (_root, _signal, changed) => {
      if (!library.folderThere) {
        throw new Error('No folder to watch.');
      }
      const watch = new FakeWatch(changed);
      watches.push(watch);
      return watch;
    },
  });
  const checkFinds = (next: ShareReading) => {
    reading = next;
    return share.check();
  };
  return { checkFinds, controller, library, reports, watches };
}

/** The IDs of the entries `reports` say changed. */
function changedIds(reports: PathChanges[]) {
  return reports.flatMap((report) => report.changed.map((change) => change.id));
}

test('changes are reported by entry and parent, together once the batch’s time is up', () => {
  const { reports, watches } = watched();
  watches[0]?.changed('Trips/a.jpg');
  watches[0]?.changed('Trips/b.jpg');
  watches[0]?.changed('Trips/a.jpg');
  vi.advanceTimersByTime(BATCH_MS - 1);
  expect(reports).toEqual([]);

  vi.advanceTimersByTime(1);
  expect(reports).toEqual([
    {
      changed: [
        { id: 'Trips/a.jpg', parentId: 'Trips' },
        { id: 'Trips/b.jpg', parentId: 'Trips' },
      ],
      everything: false,
    },
  ]);
});

test('the files the system writes, and anything in Prism’s own folders, are skipped', () => {
  const { reports, watches } = watched();
  watches[0]?.changed('.DS_Store');
  watches[0]?.changed('Trips/Thumbs.db');
  watches[0]?.changed(`Trips/${PRISM_TRASH}/a.jpg`);
  vi.advanceTimersByTime(BATCH_MS);
  expect(reports).toEqual([]);

  watches[0]?.changed('photo.jpg');
  vi.advanceTimersByTime(BATCH_MS);
  expect(changedIds(reports)).toEqual(['photo.jpg']);
});

test('a change the system can’t name, or more than ten thousand, reports everything', () => {
  const { reports, watches } = watched();
  watches[0]?.changed(null);
  vi.advanceTimersByTime(BATCH_MS);
  expect(reports).toEqual([{ changed: [], everything: true }]);

  for (let index = 0; index <= 10_000; index += 1) {
    watches[0]?.changed(`${index}.jpg`);
  }
  vi.advanceTimersByTime(BATCH_MS);
  expect(reports.at(-1)).toEqual({ changed: [], everything: true });
});

test('a watch that fails reports everything, and the next check finding the folder watches it again', async () => {
  const { checkFinds, reports, watches } = watched();
  watches[0]?.fail();
  expect(watches[0]?.isClosed).toBe(true);
  vi.advanceTimersByTime(BATCH_MS);
  expect(reports).toEqual([{ changed: [], everything: true }]);

  await checkFinds({ folderAtRoot: 'disk:1', state: 'online' });
  expect(watches).toHaveLength(2);
  watches[1]?.changed('photo.jpg');
  vi.advanceTimersByTime(BATCH_MS);
  expect(reports.at(-1)).toEqual({ changed: [], everything: true });
});

test('another folder found in the library’s place is watched instead, as a remounted share is', async () => {
  const { checkFinds, reports, watches } = watched();
  await checkFinds({ folderAtRoot: 'disk:1', state: 'online' });
  expect(watches).toHaveLength(1);

  await checkFinds({ folderAtRoot: 'disk:2', state: 'online' });
  expect(watches[0]?.isClosed).toBe(true);
  expect(watches).toHaveLength(2);
  vi.advanceTimersByTime(BATCH_MS);
  expect(reports).toEqual([{ changed: [], everything: true }]);
});

test('a folder not there at first is watched once a check finds it, as a share back online', async () => {
  const { checkFinds, library, reports, watches } = watched({ folderThere: false });
  await checkFinds({ folderAtRoot: null, state: 'gone' });
  expect(watches).toHaveLength(0);

  library.folderThere = true;
  await checkFinds({ folderAtRoot: 'disk:1', state: 'online' });
  expect(watches).toHaveLength(1);
  vi.advanceTimersByTime(BATCH_MS);
  expect(reports).toEqual([{ changed: [], everything: true }]);
});

test('a check that gives up waiting leaves the folder watched as it was', async () => {
  const { checkFinds, reports, watches } = watched();
  await checkFinds({ folderAtRoot: 'disk:1', state: 'online' });
  await checkFinds({ state: 'offline' });
  expect(watches).toHaveLength(1);
  expect(watches[0]?.isClosed).toBe(false);

  watches[0]?.changed('photo.jpg');
  vi.advanceTimersByTime(BATCH_MS);
  expect(reports).toEqual([{ changed: [{ id: 'photo.jpg', parentId: '.' }], everything: false }]);
});

test('changes not yet reported when the watch stops are dropped', () => {
  const { controller, reports, watches } = watched();
  watches[0]?.changed('photo.jpg');
  controller.abort();
  vi.advanceTimersByTime(BATCH_MS);
  expect(reports).toEqual([]);
});
