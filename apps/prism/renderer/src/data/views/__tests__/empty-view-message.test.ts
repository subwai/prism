import { type EmptyView, emptyViewMessage } from '#data/views/empty-view-message';
import { expect, test } from 'vitest';

/** A folder the catalog has read whole, holding folders, shown in the filmstrip, online. */
const FOLDER_OF_FOLDERS: EmptyView = {
  depth: 'direct',
  hasSubfolders: true,
  isFiltered: false,
  isFolderRead: true,
  isLoading: false,
  isOffline: false,
  isSearching: false,
  mode: 'filmstrip',
};

test('a view still reading its folder says it is looking', () => {
  expect(emptyViewMessage({ ...FOLDER_OF_FOLDERS, isLoading: true }).title).toBe('Looking around…');
});

test('offline, a folder the catalog has read says what it holds rather than that it is looking', () => {
  // The read waits for the share, so the view stays loading for as long as the share is gone.
  const offline = { ...FOLDER_OF_FOLDERS, isLoading: true, isOffline: true };
  expect(emptyViewMessage(offline)).toEqual({
    description: 'Its photos are in the folders inside it.',
    offersSubfolders: true,
    title: 'No photos in this folder itself',
  });
  expect(emptyViewMessage({ ...offline, hasSubfolders: false, mode: 'grid' }).title).toBe(
    'A quiet corner',
  );
});

test('offline, a folder the catalog has not read says it waits for the share', () => {
  const unread = { ...FOLDER_OF_FOLDERS, isFolderRead: false, isLoading: true, isOffline: true };
  expect(emptyViewMessage(unread)).toEqual({
    description: 'Prism has not read this folder yet. It will once the share is back.',
    offersSubfolders: false,
    title: 'Share offline',
  });
});

test('the filmstrip and reader offer the subfolders of a folder that holds only folders', () => {
  for (const mode of ['filmstrip', 'reader'] as const) {
    expect(emptyViewMessage({ ...FOLDER_OF_FOLDERS, mode }).offersSubfolders).toBe(true);
  }
  // The grid shows the folders themselves, and a view of everything inside offers nothing more.
  expect(emptyViewMessage({ ...FOLDER_OF_FOLDERS, mode: 'grid' }).offersSubfolders).toBe(false);
  expect(emptyViewMessage({ ...FOLDER_OF_FOLDERS, depth: 'deep' }).offersSubfolders).toBe(false);
  expect(emptyViewMessage({ ...FOLDER_OF_FOLDERS, hasSubfolders: false })).toEqual({
    description: 'No photos or folders to show here.',
    offersSubfolders: false,
    title: 'A quiet corner',
  });
});

test('a search or filters that match nothing say so', () => {
  expect(emptyViewMessage({ ...FOLDER_OF_FOLDERS, isSearching: true })).toMatchObject({
    description: 'Try a different search.',
    title: 'No matches',
  });
  expect(emptyViewMessage({ ...FOLDER_OF_FOLDERS, isFiltered: true })).toMatchObject({
    description: 'No photos here match the filters.',
    title: 'No matches',
  });
});
