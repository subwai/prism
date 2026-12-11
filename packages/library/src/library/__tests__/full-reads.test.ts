import type * as ReadFolder from '#disk/read-folder';
import { readFolder } from '#disk/read-folder';
import { entryId } from '#library/__tests__/entry-id';
import { DAY_MS, folder, launch, listed, sizeIn } from '#library/__tests__/launches';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeEach, expect, test, vi } from 'vitest';

// Each read of a folder's contents, as it is, so the tests see which happen.
vi.mock(import('#disk/read-folder'), async (original) => {
  const actual = await original();
  return { ...actual, readFolder: vi.fn(actual.readFolder) };
});

const actual = await vi.importActual<typeof ReadFolder>('#disk/read-folder');

beforeEach(() => {
  vi.mocked(readFolder).mockClear().mockImplementation(actual.readFolder);
});

test('a launch reads every folder in full once a week, for files rewritten in place', async () => {
  const root = await folder('unchanged-');
  const catalog = await folder('unchanged-catalog-');
  await mkdir(path.join(root, 'Trips'));
  await writeFile(path.join(root, 'Trips', 'a.jpg'), 'a');
  const first = launch(root, catalog);
  await first.checkEveryFolder();
  expect(listed()).toEqual(['.', 'Trips']);
  await first.close();

  await writeFile(path.join(root, 'Trips', 'a.jpg'), 'longer');
  const inSixDays = launch(root, catalog, 6 * DAY_MS);
  await inSixDays.checkEveryFolder();
  expect(listed()).toEqual(['.']);
  await inSixDays.close();

  const inEightDays = launch(root, catalog, 8 * DAY_MS);
  await inEightDays.checkEveryFolder();
  expect(listed()).toEqual(['.', 'Trips']);
  expect(await sizeIn(inEightDays, entryId('Trips/a.jpg'))).toBe(6);
  await inEightDays.close();

  // That read counts from when it ended.
  const inTenDays = launch(root, catalog, 10 * DAY_MS);
  await inTenDays.checkEveryFolder();
  expect(listed()).toEqual(['.']);
});

/** Launches the library and closes it as its first full read gets inside the library's folder. */
async function closedDuringFullRead(root: string, catalog: string) {
  const first = launch(root, catalog);
  let closing: Promise<void> | undefined;
  vi.mocked(readFolder).mockImplementation((at, id, options) => {
    if (id !== '.') {
      closing ??= first.close();
    }
    return actual.readFolder(at, id, options);
  });
  await first.checkEveryFolder();
  await closing;
  vi.mocked(readFolder).mockImplementation(actual.readFolder);
  listed();
}

test('a launch takes up a full read the library closed during, leaving the folders it read', async () => {
  const root = await folder('unchanged-');
  const catalog = await folder('unchanged-catalog-');
  await mkdir(path.join(root, 'Album'));
  await mkdir(path.join(root, 'Trips'));
  await writeFile(path.join(root, 'Trips', 'a.jpg'), 'a');
  await closedDuringFullRead(root, catalog);

  // Rewritten in place, which only a full read finds.
  await writeFile(path.join(root, 'Trips', 'a.jpg'), 'longer');
  const again = launch(root, catalog, DAY_MS);
  await again.checkEveryFolder();
  expect(listed()).toEqual(['Album', 'Trips']);
  expect(await sizeIn(again, entryId('Trips/a.jpg'))).toBe(6);
  await again.close();

  // It got to the end, so the next launch reads only what changed.
  const later = launch(root, catalog, 2 * DAY_MS);
  await later.checkEveryFolder();
  expect(listed()).toEqual(['.']);
});

test('a full read taken up again leaves the folders the window read since it began', async () => {
  const root = await folder('unchanged-');
  const catalog = await folder('unchanged-catalog-');
  await mkdir(path.join(root, 'Album'));
  await mkdir(path.join(root, 'Trips'));
  await closedDuringFullRead(root, catalog);

  const opened = launch(root, catalog, DAY_MS);
  await opened.readFolder('Trips');
  await opened.close();
  listed();

  const again = launch(root, catalog, 2 * DAY_MS);
  await again.checkEveryFolder();
  expect(listed()).toEqual(['Album']);
});

test('a launch starts a full read afresh once the one the library closed during is a week old', async () => {
  const root = await folder('unchanged-');
  const catalog = await folder('unchanged-catalog-');
  await mkdir(path.join(root, 'Album'));
  await closedDuringFullRead(root, catalog);

  const again = launch(root, catalog, 8 * DAY_MS);
  await again.checkEveryFolder();
  expect(listed()).toEqual(['.', 'Album']);
});

test('reading the library again reads every folder, even with a full read to take up', async () => {
  const root = await folder('unchanged-');
  const catalog = await folder('unchanged-catalog-');
  await mkdir(path.join(root, 'Album'));
  await mkdir(path.join(root, 'Trips'));
  await closedDuringFullRead(root, catalog);

  const again = launch(root, catalog, DAY_MS);
  // Asked for as the launch's check takes the full read up again: a new one follows it.
  let reading: Promise<void> | undefined;
  vi.mocked(readFolder).mockImplementation((at, id, options) => {
    reading ??= again.readEveryFolder();
    return actual.readFolder(at, id, options);
  });
  await again.checkEveryFolder();
  vi.mocked(readFolder).mockImplementation(actual.readFolder);
  // The check settles once the new read has, which took over from the one taken up again and
  // read every folder in its place. A folder under way as it was asked for may be read twice.
  expect(new Set(listed())).toEqual(new Set(['.', 'Album', 'Trips']));
  await reading;
});

test('reading the library again reads every folder in full once, however often it is asked', async () => {
  const root = await folder('unchanged-');
  const catalog = await folder('unchanged-catalog-');
  await mkdir(path.join(root, 'Trips'));
  await writeFile(path.join(root, 'Trips', 'a.jpg'), 'a');
  const first = launch(root, catalog);
  await first.checkEveryFolder();
  listed();
  await first.close();

  await writeFile(path.join(root, 'Trips', 'a.jpg'), 'longer');
  const later = launch(root, catalog, 5 * DAY_MS);
  await later.checkEveryFolder();
  expect(listed()).toEqual(['.']);
  const reading = later.readEveryFolder();
  expect(later.readEveryFolder()).toBe(reading);
  await reading;
  // Folders this session looked at included.
  expect(listed()).toEqual(['.', 'Trips']);
  expect(await sizeIn(later, entryId('Trips/a.jpg'))).toBe(6);
  await later.close();

  // A week after the launch's full read, but not after this one.
  const inEightDays = launch(root, catalog, 8 * DAY_MS);
  await inEightDays.checkEveryFolder();
  expect(listed()).toEqual(['.']);
});

test('reading the library again during a launch’s check stops the check and reads in its place', async () => {
  const root = await folder('unchanged-');
  const catalog = await folder('unchanged-catalog-');
  await mkdir(path.join(root, 'Album'));
  await mkdir(path.join(root, 'Trips'));
  const first = launch(root, catalog);
  await first.checkEveryFolder();
  await first.close();
  await writeFile(path.join(root, 'Trips', 'a.jpg'), 'a');
  listed();

  const again = launch(root, catalog, DAY_MS);
  const shown: { fullRead: boolean; looked: number }[] = [];
  again.activity.onChange(() => {
    const { walk } = again.activity.current();
    if (walk) {
      shown.push({ fullRead: walk.fullRead, looked: walk.looked });
    }
  });
  // Asked for as the check reads the one folder that changed.
  let reading: Promise<void> | undefined;
  vi.mocked(readFolder).mockImplementation((at, id, options) => {
    if (id !== '.') {
      reading ??= again.readEveryFolder();
    }
    return actual.readFolder(at, id, options);
  });
  await again.checkEveryFolder();
  vi.mocked(readFolder).mockImplementation(actual.readFolder);
  await reading;
  // The check settles once the full read has, which took over from the check and read every
  // folder: those the check read too, as a read is shared only while it waits for its turn.
  expect(listed().filter((id) => id !== 'Trips')).toEqual(['.', '.', 'Album']);
  const firstFullRead = shown.findIndex((each) => each.fullRead);
  expect(shown.slice(firstFullRead).every((each) => each.fullRead)).toBe(true);
  const counts = shown.slice(firstFullRead).map((each) => each.looked);
  expect(counts).toEqual(counts.toSorted((one, other) => one - other));
  expect(again.activity.current().lastCheck).toMatchObject({ complete: true, fullRead: true });
});

test('a launch’s check that reading the library again stops lets photos’ details go on', async () => {
  const root = await folder('unchanged-');
  const catalog = await folder('unchanged-catalog-');
  await mkdir(path.join(root, 'Album'));
  const first = launch(root, catalog);
  await first.checkEveryFolder();
  await first.close();
  await writeFile(path.join(root, 'Album', 'a.jpg'), 'a');

  const again = launch(root, catalog, DAY_MS);
  // Whether details waited for the check, as the check and then the full read walked.
  const held: { fullRead: boolean; waiting: boolean }[] = [];
  again.activity.onChange(() => {
    const { walk, waitingForLaunchCheck } = again.activity.current();
    if (walk) {
      held.push({ fullRead: walk.fullRead, waiting: waitingForLaunchCheck });
    }
  });
  // Asked for as the check reads the one folder that changed.
  let reading: Promise<void> | undefined;
  vi.mocked(readFolder).mockImplementation((at, id, options) => {
    if (id !== '.') {
      reading ??= again.readEveryFolder();
    }
    return actual.readFolder(at, id, options);
  });
  await again.checkEveryFolder();
  vi.mocked(readFolder).mockImplementation(actual.readFolder);
  await reading;
  expect(held.filter((each) => !each.fullRead).map((each) => each.waiting)).toContain(true);
  expect(held.filter((each) => each.fullRead).map((each) => each.waiting)).not.toContain(true);
  expect(again.scheduler.isPaused('launch check')).toBe(false);
});
