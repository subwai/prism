import { lstatExactly, statExactly } from '#disk/exact-stats';
import { inodeOf } from '@prism/media';
import { expect, test, vi } from 'vitest';

// An inode NTFS gave a file on CI, which a JavaScript number can't hold: Node gives `…104`.
const EXACT = '10133099162973103';

const disk = vi.hoisted(() => ({ inode: 0, looks: 0 }));

vi.mock(import('node:fs/promises'), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    lstat: vi.fn(async (path: string) =>
      Object.assign(await original.lstat(path), { ino: disk.inode }),
    ) as unknown as typeof original.lstat,
    stat: vi.fn(async (path: string) =>
      Object.assign(await original.stat(path), { ino: disk.inode }),
    ) as unknown as typeof original.stat,
  };
});

vi.mock(import('@prism/fs-native'), async (importOriginal) => ({
  ...(await importOriginal()),
  readFileId: () => {
    disk.looks += 1;
    return Promise.resolve('10133099162973103');
  },
}));

const file = import.meta.filename;

test('an inode too large for a JavaScript number is read exactly', async () => {
  disk.inode = Number(EXACT);
  expect(String(disk.inode)).not.toBe(EXACT);
  expect(inodeOf(await statExactly(file))).toBe(EXACT);
  expect(inodeOf(await lstatExactly(file))).toBe(EXACT);
});

test('any other inode is Node’s own, with no second look', async () => {
  disk.inode = 281_474_976;
  disk.looks = 0;
  expect(inodeOf(await statExactly(file))).toBe('281474976');
  expect(disk.looks).toBe(0);
});
