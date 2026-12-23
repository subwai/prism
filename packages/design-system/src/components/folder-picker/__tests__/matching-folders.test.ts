import type { PickableFolder } from '#components/folder-picker/folder-listing';
import { findBestMatch, findMatchingFolders } from '#components/folder-picker/matching-folders';
import { describe, expect, test } from 'vitest';

function foldersNamed(...names: string[]): PickableFolder[] {
  return names.map((name) => ({ hasSubfolders: false, name, path: `/${name}`, readable: true }));
}

function namesOf(folders: PickableFolder[]): string[] {
  return folders.map((folder) => folder.name);
}

describe('findMatchingFolders', () => {
  test('finds names that contain what is typed, those that start with it first', () => {
    const folders = foldersNamed('Best of 2024', '2023', '2024');
    expect(namesOf(findMatchingFolders(folders, '2024'))).toEqual(['2024', 'Best of 2024']);
  });

  test('ignores case, and how the disk spells an accented letter', () => {
    const folders = foldersNamed('Åre'.normalize('NFD'), 'Oslo');
    expect(findMatchingFolders(folders, 'åre')).toEqual([folders[0]]);
  });

  test('shows hidden folders only once a dot is typed', () => {
    const folders = foldersNamed('.cache', 'Photos');
    expect(namesOf(findMatchingFolders(folders, ''))).toEqual(['Photos']);
    expect(namesOf(findMatchingFolders(folders, 'cache'))).toEqual([]);
    expect(namesOf(findMatchingFolders(folders, '.'))).toEqual(['.cache']);
  });
});

describe('findBestMatch', () => {
  test('takes a name typed exactly, then in any case, then the first match', () => {
    const matches = foldersNamed('Photos 2024', 'Photos', 'photos');
    expect(findBestMatch(matches, 'photos')?.name).toBe('photos');
    expect(findBestMatch(matches, 'PHOTOS')?.name).toBe('Photos');
    expect(findBestMatch(matches, 'Pho')?.name).toBe('Photos 2024');
    expect(findBestMatch([], 'Pho')).toBeNull();
  });
});
