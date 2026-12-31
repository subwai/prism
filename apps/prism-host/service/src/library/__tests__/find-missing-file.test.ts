import { findMissingFile, type ListedEntry } from '#library/find-missing-file';
import { makeTempFolder } from '#notes/uploads/__tests__/upload-temp';
import { mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from 'vitest';

const TAKEN = new Date('2026-07-01T10:00:00Z');

/**
 * What the catalog lists in each folder: a photo with its sidecar, and one in a subfolder beside an
 * empty folder.
 */
const LISTED: Record<string, ListedEntry[]> = {
  '.': [
    { id: 'Trips', kind: 'directory', modifiedMs: null, sidecar: null, size: null },
    { id: 'Empty', kind: 'directory', modifiedMs: null, sidecar: null, size: null },
    {
      id: 'cat.jpg',
      kind: 'image',
      modifiedMs: TAKEN.getTime(),
      sidecar: { modifiedMs: TAKEN.getTime(), name: 'cat.xmp', size: 4 },
      size: 3,
    },
  ],
  Trips: [
    { id: 'Trips/beach.jpg', kind: 'image', modifiedMs: TAKEN.getTime(), sidecar: null, size: 5 },
  ],
};

/** A copy of the listed files, and a look through it for one that is missing. */
async function makeCopy() {
  const folder = await makeTempFolder('prism-library-copy-');
  const write = async (id: string, content: string, modified = TAKEN) => {
    const file = path.join(folder, id);
    await writeFile(file, content);
    await utimes(file, modified, modified);
  };
  await mkdir(path.join(folder, 'Trips'));
  await write('cat.jpg', 'cat');
  await write('cat.xmp', 'edit');
  await write('Trips/beach.jpg', 'beach');
  const find = () => findMissingFile(folder, (folderId) => LISTED[folderId] ?? []);
  return { find, folder, write };
}

test('finds nothing missing from a whole copy, whatever else is in it', async () => {
  const { find, write } = await makeCopy();
  await write('Trips/new.jpg', 'new');
  expect(await find()).toBeNull();
});

test('names a file that isn’t there, or is another version', async () => {
  const { find, folder, write } = await makeCopy();
  await write('Trips/beach.jpg', 'sunny beach');
  expect(await find()).toBe('Trips/beach.jpg');

  // Rated since it was copied, which can leave its size the same.
  await write('Trips/beach.jpg', 'beach', new Date(TAKEN.getTime() + 1000));
  expect(await find()).toBe('Trips/beach.jpg');

  await rm(path.join(folder, 'Trips'), { recursive: true });
  expect(await find()).toBe('Trips/beach.jpg');
});

test('names a sidecar that wasn’t copied with its photo', async () => {
  const { find, folder } = await makeCopy();
  await rm(path.join(folder, 'cat.xmp'));
  expect(await find()).toBe('cat.xmp');
});
