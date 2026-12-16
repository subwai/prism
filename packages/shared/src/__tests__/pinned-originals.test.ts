import { pinnedFolderHolding, withFolderPinned } from '#pinned-originals';
import { describe, expect, test } from 'vitest';

describe('the pinned folder holding a folder', () => {
  test('is the folder itself, or one above it', () => {
    const pinned = ['Trips/Beach', 'Work'];
    expect(pinnedFolderHolding(pinned, 'Trips/Beach')).toBe('Trips/Beach');
    expect(pinnedFolderHolding(pinned, 'Trips/Beach/Day 1')).toBe('Trips/Beach');
    expect(pinnedFolderHolding(pinned, 'Trips')).toBeNull();
    expect(pinnedFolderHolding(pinned, 'Trips/Beachfront')).toBeNull();
  });

  test('is the whole library for every folder once it is pinned', () => {
    expect(pinnedFolderHolding(['.'], 'Trips/Beach')).toBe('.');
    expect(pinnedFolderHolding(['.'], '.')).toBe('.');
  });
});

describe('pinning and unpinning', () => {
  test('pinning a folder keeps the list in order', () => {
    expect(withFolderPinned(['Work'], 'Trips', true)).toEqual(['Trips', 'Work']);
  });

  test('pinning a folder inside a pinned one changes nothing', () => {
    expect(withFolderPinned(['Trips'], 'Trips/Beach', true)).toEqual(['Trips']);
  });

  test('pinning a folder replaces the pins inside it', () => {
    expect(withFolderPinned(['Trips/Beach', 'Trips/Snow', 'Work'], 'Trips', true)).toEqual([
      'Trips',
      'Work',
    ]);
    expect(withFolderPinned(['Trips', 'Work'], '.', true)).toEqual(['.']);
  });

  test('unpinning takes off only that folder’s own pin', () => {
    expect(withFolderPinned(['Trips', 'Work'], 'Trips', false)).toEqual(['Work']);
    expect(withFolderPinned(['Trips'], 'Trips/Beach', false)).toEqual(['Trips']);
  });
});
