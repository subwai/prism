import { renameEntry } from '#edits/rename';
import { listedIn } from '#library/__tests__/launches';
import { PhotoLibrary } from '#library/library';
import { emptyFilter } from '@prism/shared';
import { access, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

const PHOTO = path.join('Trips', 'photo.jpg');

async function listed() {
  const root = await mkdtemp(path.join(tmpdir(), 'photo-rename-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  await mkdir(path.join(root, 'Trips'));
  await writeFile(path.join(root, PHOTO), 'photo');
  await writeFile(path.join(root, 'Trips', 'other.jpg'), 'other');
  const library = PhotoLibrary.open(await realpath(root));
  onTestFinished(() => library.close());
  await library.readFolder('.');
  await library.readFolder('Trips');
  return { library, root };
}

test('renames a photo in its folder, and reports it moved', async () => {
  const { library, root } = await listed();
  const renamed = path.join('Trips', 'beach.jpg');
  const { entry, changes } = await renameEntry(library, PHOTO, 'beach.jpg');
  expect(entry).toMatchObject({ id: renamed, kind: 'image', name: 'beach.jpg', parentId: 'Trips' });
  expect(changes).toEqual([
    {
      contentChanged: false,
      entry: null,
      folderContentsChanged: true,
      id: PHOTO,
      parentId: 'Trips',
    },
    { contentChanged: false, entry, folderContentsChanged: true, id: renamed, parentId: 'Trips' },
  ]);
  await expect(readdir(path.join(root, 'Trips'))).resolves.toEqual(['beach.jpg', 'other.jpg']);
  // The watcher's report of the same rename has nothing left to say.
  await expect(
    library.describeChanges([
      { id: PHOTO, parentId: 'Trips' },
      { id: renamed, parentId: 'Trips' },
    ]),
  ).resolves.toEqual([]);
});

test('renames a folder, and finds what is inside under its new name', async () => {
  const { library } = await listed();
  const { entry } = await renameEntry(library, 'Trips', 'Holidays');
  expect(entry).toMatchObject({ id: 'Holidays', kind: 'directory' });
  await expect(library.resolve(path.join('Holidays', 'photo.jpg'))).resolves.toMatch(
    /photo\.jpg$/u,
  );
});

test('answers once the catalog lists the entry under its new name, for the window to read', async () => {
  const { library } = await listed();
  await renameEntry(library, PHOTO, 'beach.jpg');
  const entries = await listedIn(library, 'Trips');
  expect(entries.map(({ name }) => name)).toEqual(['beach.jpg', 'other.jpg']);
});

test('never replaces another entry', async () => {
  const { library, root } = await listed();
  await expect(renameEntry(library, PHOTO, 'other.jpg')).rejects.toThrow(
    'The name “other.jpg” is already taken. Choose a different name.',
  );
  await expect(readdir(path.join(root, 'Trips'))).resolves.toEqual(['other.jpg', 'photo.jpg']);
});

test('only changes the capitalization when that is all that differs', async () => {
  const { library, root } = await listed();
  const { entry } = await renameEntry(library, PHOTO, 'Photo.jpg');
  expect(entry.id).toBe(path.join('Trips', 'Photo.jpg'));
  // Sorted here, as NTFS lists names regardless of case and other disks by their characters.
  const names = await readdir(path.join(root, 'Trips'));
  expect(names.toSorted()).toEqual(['Photo.jpg', 'other.jpg']);
});

test('shows a capitalization change once, on a disk that ignores case', async ({ skip }) => {
  const { library, root } = await listed();
  const caseSensitive = await access(path.join(root, PHOTO.toUpperCase())).then(
    () => false,
    () => true,
  );
  skip(caseSensitive, 'The disk tells names apart by case.');
  const viewId = 'case-rename-view';
  await library.catalog.call('openView', viewId, {
    descending: false,
    directoryId: 'Trips',
    filter: emptyFilter(),
    recursive: false,
    search: '',
    show: 'all',
    sort: 'name',
    suggesting: false,
  });
  await renameEntry(library, PHOTO, 'Photo.jpg');
  await library.catalog.committed();
  const view = await library.catalog.call('refreshView', viewId);
  if (!view) {
    throw new Error('The view closed.');
  }
  const rows = await library.catalog.call('viewRows', viewId, view.version, 0, 10);
  await library.catalog.call('closeView', viewId);
  expect(rows?.map(({ id }) => id)).toEqual([
    path.join('Trips', 'other.jpg'),
    path.join('Trips', 'Photo.jpg'),
  ]);
});

test('keeping the same name changes nothing', async () => {
  const { library } = await listed();
  await expect(renameEntry(library, PHOTO, 'photo.jpg')).resolves.toMatchObject({
    changes: [],
    entry: { id: PHOTO },
  });
});

test.each([
  ['', 'Enter a name.'],
  ['   ', 'Enter a name.'],
  ['..', '“..” can’t be used as a name.'],
  ['a/b.jpg', '“a/b.jpg” can’t be used as a name.'],
  ['.DS_Store', '“.DS_Store” can’t be used as a name.'],
  ['x'.repeat(256), 'That name is too long.'],
])('refuses the name %j', async (name, message) => {
  const { library } = await listed();
  await expect(renameEntry(library, PHOTO, name)).rejects.toThrow(message);
});

test('refuses the open folder, and entries outside it', async () => {
  const { library } = await listed();
  await expect(renameEntry(library, '.', 'Elsewhere')).rejects.toThrow(
    'The open folder can’t be renamed here.',
  );
  await expect(renameEntry(library, '../outside.jpg', 'inside.jpg')).rejects.toThrow(
    'Expected an entry inside the library.',
  );
});
