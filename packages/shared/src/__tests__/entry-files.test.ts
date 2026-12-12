import { entryIdOfFile, entryIdOfRelativePath, fileOfEntry } from '#entry-files';
import path from 'node:path';
import { expect, test } from 'vitest';

// These run on every system the checks run on: on a Mac the paths join names with `/`, and on
// the Windows runner with `\`, while the IDs join them with `/` on both.

const root = path.resolve('Photos');
const onWindows = path.sep === '\\';

test('an ID names the file at its names inside the library, on this system', () => {
  expect(fileOfEntry(root, '2019/Beach/IMG_1.jpg')).toBe(
    path.join(root, '2019', 'Beach', 'IMG_1.jpg'),
  );
  expect(fileOfEntry(root, '.')).toBe(root);
});

test('a path from the disk becomes an ID with `/` between its names', () => {
  expect(entryIdOfRelativePath(path.join('2019', 'Beach', 'IMG_1.jpg'))).toBe(
    '2019/Beach/IMG_1.jpg',
  );
  expect(entryIdOfRelativePath('')).toBe('.');
  expect(entryIdOfFile(root, path.join(root, '2019', 'IMG_1.jpg'))).toBe('2019/IMG_1.jpg');
  expect(entryIdOfFile(root, root)).toBe('.');
});

test('a file outside the library has no ID', () => {
  expect(entryIdOfFile(root, path.join(root, '..', 'Other', 'a.jpg'))).toBeNull();
  expect(entryIdOfFile(root, path.resolve(root, '..'))).toBeNull();
});

test('a file whose name starts with two dots is still inside', () => {
  expect(entryIdOfFile(root, path.join(root, '..a.jpg'))).toBe('..a.jpg');
});

test.skipIf(onWindows)('on a Mac, a `\\` in a name stays part of the name', () => {
  expect(fileOfEntry(root, String.raw`Trips/a\b.jpg`)).toBe(`${root}/Trips/a\\b.jpg`);
  expect(entryIdOfFile(root, `${root}/Trips/a\\b.jpg`)).toBe(String.raw`Trips/a\b.jpg`);
});

test.runIf(onWindows)('on Windows, an ID with a name holding `\\` is refused', () => {
  expect(() => fileOfEntry(root, String.raw`Trips/..\..\outside.jpg`)).toThrow();
});
