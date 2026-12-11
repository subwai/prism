import type * as ReadFolder from '#disk/read-folder';
import { readFolder, readFolderTimes } from '#disk/read-folder';
import { Share, type ShareState } from '#disk/share/share';
import { entryId } from '#library/__tests__/entry-id';
import {
  DAY_MS,
  entriesIn,
  folder,
  idsOf,
  launch,
  listed,
  sizeIn,
} from '#library/__tests__/launches';
import { PhotoLibrary } from '#library/library';
import { mkdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeEach, expect, onTestFinished, test, vi } from 'vitest';

// Each read of a folder's contents and look at its own times, as they are, so the tests see which
// happen.
vi.mock(import('#disk/read-folder'), async (original) => {
  const actual = await original();
  return {
    ...actual,
    readFolder: vi.fn(actual.readFolder),
    readFolderTimes: vi.fn(actual.readFolderTimes),
  };
});

const actual = await vi.importActual<typeof ReadFolder>('#disk/read-folder');

beforeEach(() => {
  vi.mocked(readFolder).mockClear();
  // Back to the disk's own times, as `timesStay` sets others.
  vi.mocked(readFolderTimes).mockClear().mockImplementation(actual.readFolderTimes);
});

/**
 * As a share whose folder `folderId` keeps its times from now on, whatever happens to it, so a
 * launch looking at it reads it only if the catalog kept no folder times of it.
 */
async function timesStay(root: string, folderId: string) {
  const now = await actual.readFolderTimes(root, folderId);
  vi.mocked(readFolderTimes).mockImplementation((at, id) =>
    id === folderId ? Promise.resolve(now) : actual.readFolderTimes(at, id),
  );
}

test('a launch lists only the folders that changed, and still walks into those that did not', async () => {
  const root = await folder('unchanged-');
  const catalog = await folder('unchanged-catalog-');
  await mkdir(path.join(root, 'Trips', 'Beach'), { recursive: true });
  await writeFile(path.join(root, 'Trips', 'a.jpg'), 'a');
  const first = launch(root, catalog);
  await first.checkEveryFolder();
  // An empty catalog reads every folder.
  expect(listed()).toEqual(['.', 'Trips', entryId('Trips/Beach')]);
  await first.close();

  // A file rewritten in place leaves its folder as it was; one added deep inside does not.
  await writeFile(path.join(root, 'Trips', 'a.jpg'), 'longer');
  await writeFile(path.join(root, 'Trips', 'Beach', 'b.jpg'), '');
  const again = launch(root, catalog);
  await again.checkEveryFolder();
  expect(listed()).toEqual(['.', entryId('Trips/Beach')]);
  expect(vi.mocked(readFolderTimes).mock.calls.map(([, id]) => id)).toContain('Trips');
  const beach = await entriesIn(again, entryId('Trips/Beach'));
  expect(idsOf(beach)).toEqual([entryId('Trips/Beach/b.jpg')]);
  // The file rewritten is found once the window reads its folder.
  expect(await sizeIn(again, entryId('Trips/a.jpg'))).toBe(6);
});

test('a launch reads a folder an entry came to or left, even with its times set back', async () => {
  const root = await folder('unchanged-');
  const catalog = await folder('unchanged-catalog-');
  await mkdir(path.join(root, 'Album'));
  await mkdir(path.join(root, 'Trips'));
  await writeFile(path.join(root, 'Album', 'a.jpg'), '');
  const first = launch(root, catalog);
  await first.checkEveryFolder();
  await first.close();

  await rm(path.join(root, 'Album', 'a.jpg'));
  const before = await stat(path.join(root, 'Trips'));
  await writeFile(path.join(root, 'Trips', 'b.jpg'), '');
  // As a copy that keeps folders' times does: the change time still moves.
  await utimes(path.join(root, 'Trips'), before.atime, before.mtime);
  listed();
  const again = launch(root, catalog);
  await again.checkEveryFolder();
  expect(listed()).toEqual(['.', 'Album', 'Trips']);
  expect(await entriesIn(again, 'Album')).toEqual([]);
  expect(idsOf(await entriesIn(again, 'Trips'))).toEqual([entryId('Trips/b.jpg')]);
});

/** An error the system gives for a folder or file the app has no permission to read. */
function noPermission() {
  return Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
}

/**
 * Reads `folderId` as a folder the app may not read: the read fails before it finds an entry.
 * Set up by the test rather than by a folder's mode, which can't take reading away on Windows.
 */
function unreadable(folderId: string) {
  vi.mocked(readFolder).mockImplementation((at, id, options) =>
    id === folderId ? failedRead(noPermission()) : actual.readFolder(at, id, options),
  );
}

/**
 * Reads `folderId` as a folder whose names can be listed but nothing inside looked at: each entry
 * comes with an error and without its details, and the read gives no folder times.
 */
function closedInside(folderId: string) {
  vi.mocked(readFolder).mockImplementation(async function* readClosedInside(at, id, options) {
    for await (const part of actual.readFolder(at, id, options)) {
      if (id !== folderId) {
        yield part;
      } else if (part.kind === 'entry') {
        const { metadata: _unread, ...entry } = part.entry;
        const { message } = noPermission();
        yield { error: { entryId: entry.id, message, path: entry.id }, kind: 'error' };
        yield { entry, kind: 'entry' };
      }
    }
  });
}

/** Lets every folder be read as it is on disk again. */
function readableAgain() {
  vi.mocked(readFolder).mockImplementation(actual.readFolder);
}

test('a launch reads again a folder whose last read failed', async () => {
  const root = await folder('unchanged-');
  const catalog = await folder('unchanged-catalog-');
  await mkdir(path.join(root, 'Album'));
  const first = launch(root, catalog);
  await first.checkEveryFolder();
  await first.close();

  await timesStay(root, 'Album');
  const second = launch(root, catalog);
  unreadable('Album');
  onTestFinished(readableAgain);
  await expect(second.readFolder('Album')).resolves.toMatchObject({
    error: expect.stringMatching(/EACCES/u),
  });
  await second.close();

  readableAgain();
  await writeFile(path.join(root, 'Album', 'a.jpg'), '');
  listed();
  const third = launch(root, catalog);
  await third.checkEveryFolder();
  expect(listed()).toEqual(['.', 'Album']);
  expect(idsOf(await entriesIn(third, 'Album'))).toEqual([entryId('Album/a.jpg')]);
});

test("a launch reads again a folder whose last read could not read every entry's details", async () => {
  const root = await folder('unchanged-');
  const catalog = await folder('unchanged-catalog-');
  await mkdir(path.join(root, 'Album'));
  await writeFile(path.join(root, 'Album', 'a.jpg'), 'a');
  closedInside('Album');
  onTestFinished(readableAgain);
  const first = launch(root, catalog);
  await first.checkEveryFolder();
  expect(await sizeIn(first, entryId('Album/a.jpg'))).toBeUndefined();
  await first.close();

  await timesStay(root, 'Album');
  readableAgain();
  listed();
  const again = launch(root, catalog);
  await again.checkEveryFolder();
  expect(listed()).toEqual(['.', 'Album']);
  expect(await sizeIn(again, entryId('Album/a.jpg'))).toBe(1);
});

test('a launch reads a folder new to the catalog without looking for its folder times', async () => {
  const root = await folder('unchanged-');
  const catalog = await folder('unchanged-catalog-');
  await mkdir(path.join(root, 'Trips'));
  const first = launch(root, catalog);
  await first.checkEveryFolder();
  await first.close();

  await mkdir(path.join(root, 'Trips', 'Beach'));
  listed();
  vi.mocked(readFolderTimes).mockClear();
  const again = launch(root, catalog, DAY_MS);
  await again.checkEveryFolder();
  expect(listed()).toEqual(['.', 'Trips', entryId('Trips/Beach')]);
  expect(vi.mocked(readFolderTimes).mock.calls.map(([, id]) => id)).toEqual(['Trips']);
});

/** A read that fails with `error` before it finds an entry. */
// oxlint-disable-next-line require-yield -- It yields nothing, as the read it stands for fails.
async function* failedRead(error: Error): AsyncGenerator<never, void> {
  throw error;
}

/**
 * As a share on which the folder `folderId` is listed in its parent but cannot be looked at or
 * read by its path, as SMB on macOS answers for names that end in a dot or a space.
 */
function unreachable(folderId: string) {
  const missing = () => Object.assign(new Error(`ENOENT: ${folderId}`), { code: 'ENOENT' });
  vi.mocked(readFolderTimes).mockImplementation((at, id) =>
    id === folderId ? Promise.reject(missing()) : actual.readFolderTimes(at, id),
  );
  vi.mocked(readFolder).mockImplementation((at, id, options) =>
    id === folderId ? failedRead(missing()) : actual.readFolder(at, id, options),
  );
  onTestFinished(() => {
    vi.mocked(readFolder).mockImplementation(actual.readFolder);
  });
}

// Windows can't hold a name that ends in a dot, which this is about.
test.skipIf(process.platform === 'win32')(
  'a launch leaves unread a folder that cannot be looked at while its parent is unchanged',
  async () => {
    const root = await folder('unchanged-');
    const catalog = await folder('unchanged-catalog-');
    await mkdir(path.join(root, 'Pictures', 'Bababear.'), { recursive: true });
    unreachable(entryId('Pictures/Bababear.'));
    const first = launch(root, catalog);
    await first.checkEveryFolder();
    expect(listed()).toEqual(['.', 'Pictures', entryId('Pictures/Bababear.')]);
    await first.close();

    const again = launch(root, catalog, DAY_MS);
    await again.checkEveryFolder();
    expect(listed()).toEqual(['.']);
    // The window asking for it still reads it, and is sent that it failed.
    await expect(again.readFolder(entryId('Pictures/Bababear.'))).resolves.toMatchObject({
      error: expect.stringMatching(/ENOENT/u),
    });
    await again.close();
    listed();

    // Anything that comes to or leaves its parent has it read again.
    await writeFile(path.join(root, 'Pictures', 'a.jpg'), '');
    const later = launch(root, catalog, 2 * DAY_MS);
    await later.checkEveryFolder();
    expect(listed()).toEqual(['.', 'Pictures', entryId('Pictures/Bababear.')]);
  },
);

test("the share's return looks again at every folder, those read or checked this session too", async () => {
  const root = await folder('unchanged-');
  await mkdir(path.join(root, 'Trips', 'Beach'), { recursive: true });
  const share = { state: 'online' as ShareState };
  const library = PhotoLibrary.open(root, {
    share: new Share(() => Promise.resolve({ state: share.state })),
  });
  onTestFinished(() => library.close());
  await library.checkEveryFolder();
  await library.checkEveryFolder();
  vi.mocked(readFolderTimes).mockClear();
  listed();

  share.state = 'offline';
  await library.share.check();
  share.state = 'online';
  await library.share.check();
  await library.checkEveryFolder();
  expect(
    vi
      .mocked(readFolderTimes)
      .mock.calls.map(([, id]) => id)
      .toSorted(),
  ).toEqual(['Trips', entryId('Trips/Beach')]);
  // The library's own folder is read in full, as every check's walk reads it.
  expect(listed()).toEqual(['.']);
});
