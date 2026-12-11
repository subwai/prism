import { fromLibraryPath, toLibraryPath } from '#disk/safe-write/library-path';
import path from 'node:path';
import { expect, test } from 'vitest';

const root = path.join(path.sep, 'Volumes', 'Photos');

test('a library path is relative to the root, with / between names on every system', () => {
  expect(toLibraryPath(root, path.join(root, '2019', 'Beach', 'IMG_0412.jpg'))).toBe(
    '2019/Beach/IMG_0412.jpg',
  );
});

test('a library path turns back into the same file on this system', () => {
  const file = path.join(root, '2019', 'Beach', 'IMG_0412.jpg');
  expect(fromLibraryPath(root, toLibraryPath(root, file))).toBe(file);
});

test('a file outside the library, or the root itself, has no library path', () => {
  expect(() => toLibraryPath(root, path.join(root, '..', 'Other', 'IMG.jpg'))).toThrow();
  expect(() => toLibraryPath(root, root)).toThrow();
});

test('a library path that would leave the library is refused', () => {
  expect(() => fromLibraryPath(root, '../Other/IMG.jpg')).toThrow();
  expect(() => fromLibraryPath(root, '2019//IMG.jpg')).toThrow();
});
