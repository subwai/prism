import {
  ancestorsOfHiddenFolders,
  isPathHidden,
  nearestVisibleFolder,
  renameHiddenFolders,
  topLevelHiddenFolders,
} from '#hidden-folders';
import { describe, expect, test } from 'vitest';

describe('isPathHidden', () => {
  test('matches exact hidden folders and entries inside them, never siblings or root', () => {
    const hidden = new Set(['2024/Private', 'Scans']);
    expect(isPathHidden(hidden, '.')).toBe(false);
    expect(isPathHidden(hidden, '2024')).toBe(false);
    expect(isPathHidden(hidden, '2024/Private')).toBe(true);
    expect(isPathHidden(hidden, '2024/Private/photo.jpg')).toBe(true);
    expect(isPathHidden(hidden, '2024/Private/Sub/a.jpg')).toBe(true);
    expect(isPathHidden(hidden, '2024/Private2')).toBe(false);
    expect(isPathHidden(hidden, 'Scans/id.png')).toBe(true);
    expect(isPathHidden(new Set(), '2024/Private')).toBe(false);
  });
});

describe('topLevelHiddenFolders', () => {
  test('deduplicates nested hidden folders and ignores root', () => {
    expect(
      topLevelHiddenFolders(['.', 'a/b/c', 'a', 'a/b', 'a-other', 'z/y', 'z/y/x', 'a']),
    ).toEqual(['a', 'a-other', 'z/y']);
  });
});

describe('ancestorsOfHiddenFolders', () => {
  test('collects every visible ancestor up to root', () => {
    expect(ancestorsOfHiddenFolders([])).toEqual(new Set());
    expect(ancestorsOfHiddenFolders(['2024/Trips/Private', '2024/Trips/Private/Inner'])).toEqual(
      new Set(['.', '2024', '2024/Trips']),
    );
  });
});

describe('nearestVisibleFolder', () => {
  test('returns folder itself when visible, or walks up to nearest visible ancestor', () => {
    const hidden = new Set(['2024/Private', 'Secret']);
    expect(nearestVisibleFolder(hidden, '2024/Public')).toBe('2024/Public');
    expect(nearestVisibleFolder(hidden, '2024/Private')).toBe('2024');
    expect(nearestVisibleFolder(hidden, '2024/Private/Nested/Deep')).toBe('2024');
    expect(nearestVisibleFolder(hidden, 'Secret/Deep')).toBe('.');
  });
});

describe('renameHiddenFolders', () => {
  test('updates renamed hidden folders and hidden descendants', () => {
    expect(
      renameHiddenFolders(['2024/Private', '2024/Private/Sub', '2024/Other'], '2024', '2025'),
    ).toEqual(['2025/Other', '2025/Private', '2025/Private/Sub']);
    expect(
      renameHiddenFolders(['2024/Private', '2024/Public'], '2024/Private', '2024/Vault'),
    ).toEqual(['2024/Public', '2024/Vault']);
  });
});
