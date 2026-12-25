import {
  createShareCheck,
  filesOwnFailures,
  mountPointOf,
  Share,
  type ShareState,
  shareStateFrom,
} from '#disk/share/share';
import { ShareOfflineError } from '#disk/share/share-offline-error';
import { folder } from '#library/__tests__/launches';
import { isOfflineError } from '@prism/shared/fs-errors';
import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from 'vitest';

/** A share that every check finds in `state`. */
function at(state: ShareState) {
  return new Share(() => Promise.resolve({ state }));
}

function failed(code: string) {
  return { error: Object.assign(new Error(code), { code }), kind: 'failed' as const };
}

test('a folder is on a volume of its own where each system mounts them', () => {
  expect(mountPointOf('/Volumes/components/drivers', 'darwin')).toBe('/Volumes/components');
  expect(mountPointOf('/Volumes/Photos', 'darwin')).toBe('/Volumes/Photos');
  expect(mountPointOf('/Users/adam/Pictures', 'darwin')).toBeNull();
  expect(mountPointOf('/media/adam/Photos/2024', 'linux')).toBe('/media/adam/Photos');
  expect(mountPointOf('/run/media/adam/Photos/2024', 'linux')).toBe('/run/media/adam/Photos');
  expect(mountPointOf('/mnt/share/2024', 'linux')).toBe('/mnt/share');
  expect(mountPointOf('/home/adam/Pictures', 'linux')).toBeNull();
  expect(mountPointOf(String.raw`\\nas\photos\2024`, 'win32')).toBe(String.raw`\\nas\photos`);
  expect(mountPointOf(String.raw`E:\Photos`, 'win32')).toBe('E:');
});

test('a volume not mounted, or one that does not answer, is offline, and a folder gone from one that is, gone', () => {
  const mounted = { parent: { dev: 1, kind: 'found' }, point: { dev: 2, kind: 'found' } } as const;
  expect(shareStateFrom({ dev: 2, kind: 'found' }, mounted)).toBe('online');
  expect(shareStateFrom(failed('ENOENT'), mounted)).toBe('gone');
  // Its mount point is gone, or left behind as an empty folder of the disk holding it.
  expect(
    shareStateFrom(failed('ENOENT'), {
      parent: { dev: 1, kind: 'found' },
      point: failed('ENOENT'),
    }),
  ).toBe('offline');
  expect(
    shareStateFrom(
      { dev: 1, kind: 'found' },
      { parent: { dev: 1, kind: 'found' }, point: { dev: 1, kind: 'found' } },
    ),
  ).toBe('offline');
  expect(shareStateFrom(failed('EHOSTDOWN'), mounted)).toBe('offline');
  expect(shareStateFrom(failed('ETIMEDOUT'))).toBe('offline');
  // A folder on the system's own disk is there or gone.
  expect(shareStateFrom(failed('ENOENT'))).toBe('gone');
  // Reads of a folder the app may not read say so themselves.
  expect(shareStateFrom(failed('EACCES'))).toBe('online');
  expect(isOfflineError(failed('ENOTCONN').error)).toBe(true);
  expect(isOfflineError(failed('ENOENT').error)).toBe(false);
});

test('a share check checks at the folder and its mount point on disk', async () => {
  const disk = await folder('share-');
  const root = path.join(disk, 'Volume', 'Library');
  await mkdir(root, { recursive: true });
  await expect(createShareCheck(root, { mountPoint: null })()).resolves.toMatchObject({
    state: 'online',
  });
  await expect(
    createShareCheck(path.join(disk, 'Gone'), { mountPoint: null })(),
  ).resolves.toMatchObject({
    state: 'gone',
  });
  await expect(
    createShareCheck(root, { mountPoint: path.join(disk, 'Unmounted') })(),
  ).resolves.toMatchObject({
    state: 'offline',
  });
});

// Windows has no folder holding its drives and shares, so a mount point is never left behind.
test.skipIf(process.platform === 'win32')(
  'a mount point on the same disk as the folder holding it has nothing mounted on it',
  async () => {
    const disk = await folder('share-');
    const root = path.join(disk, 'Volume', 'Library');
    await mkdir(root, { recursive: true });

    await expect(
      createShareCheck(root, { mountPoint: path.join(disk, 'Volume') })(),
    ).resolves.toMatchObject({ state: 'offline' });
  },
);

test('a share check says which folder is at the library’s path, by its disk and inode', async () => {
  const disk = await folder('share-');
  const root = path.join(disk, 'Library');
  await mkdir(root);
  const { dev, ino } = await stat(root);

  await expect(createShareCheck(root, { mountPoint: null })()).resolves.toEqual({
    folderAtRoot: `${dev}:${ino}`,
    state: 'online',
  });
  await expect(createShareCheck(path.join(disk, 'Gone'), { mountPoint: null })()).resolves.toEqual({
    folderAtRoot: null,
    state: 'gone',
  });
});

test('isVolumeThere checks again, starting after it is asked', async () => {
  const checks: PromiseWithResolvers<'online' | 'offline'>[] = [];
  const share = new Share(async () => {
    const check = Promise.withResolvers<'online' | 'offline'>();
    checks.push(check);
    return { state: await check.promise };
  });
  const checking = share.check();
  const confirming = share.isVolumeThere();
  checks[0]?.resolve('online');
  await expect(checking).resolves.toBe('online');
  // The check under way began before, so another follows it.
  await expect.poll(() => checks.length).toBe(2);
  checks[1]?.resolve('offline');
  await expect(confirming).resolves.toBe(false);
  expect(share.state).toBe('offline');
});

test('a failure to read a photo is its file’s own only while the library’s folder is there, and not as a share goes', async () => {
  const failures = [
    ...['ENOENT', 'EACCES', 'ENOTCONN', 'EHOSTDOWN', 'ETIMEDOUT', 'EIO', 'EBUSY'].map((code) =>
      failed(code),
    ),
    { error: new ShareOfflineError(), kind: 'failed' as const },
  ];
  await expect(filesOwnFailures(at('online'), failures)).resolves.toEqual(failures.slice(0, 2));
  await expect(filesOwnFailures(at('offline'), failures)).resolves.toEqual([]);
  await expect(filesOwnFailures(at('gone'), failures)).resolves.toEqual([]);
});
