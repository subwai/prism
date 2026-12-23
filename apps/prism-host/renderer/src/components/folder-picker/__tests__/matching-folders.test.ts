import { findFolderNamed, findMatchingFolders } from '#components/folder-picker/matching-folders';
import type { HostDiskEntry } from '@prism/sync';
import { describe, expect, test } from 'vitest';

function foldersNamed(...names: string[]): HostDiskEntry[] {
  return names.map((name) => ({ hasSubfolders: false, name, path: `/${name}`, readable: true }));
}

function namesOf(folders: HostDiskEntry[]): string[] {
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

describe('findFolderNamed', () => {
  test('takes a whole name in any case, but one typed exactly first', () => {
    const folders = foldersNamed('Photos', 'photos', 'Music');
    expect(findFolderNamed(folders, 'photos')?.name).toBe('photos');
    expect(findFolderNamed(folders, 'music')?.name).toBe('Music');
    expect(findFolderNamed(folders, 'Mus')).toBeNull();
  });
});
