import {
  hostPreviewURL,
  isHostLibrary,
  SCREEN_PREVIEW_MAX_DIMENSION_PX,
  shouldUseHostPreview,
} from '#data/hosts/host-media-urls';
import { describe, expect, test } from 'vitest';

describe('host media URLs and capabilities', () => {
  test('identifies host libraries', () => {
    const folderRoot = { source: { kind: 'folder' as const, root: '/Users/test/Photos' } };
    const hostRoot = { source: { hostId: 'host-1', kind: 'host' as const, libraryId: 'lib-1' } };
    expect(isHostLibrary({})).toBe(false);
    expect(isHostLibrary(folderRoot)).toBe(false);
    expect(isHostLibrary(hostRoot)).toBe(true);
  });

  test('builds screen-sized preview URLs with encoded paths and revision cache-busting', () => {
    expect(hostPreviewURL('sess-1', 'Trips/Beach #1.jpg')).toBe(
      `media://preview/sess-1/Trips%2FBeach%20%231.jpg?maxDimensionPx=${SCREEN_PREVIEW_MAX_DIMENSION_PX}`,
    );
    expect(hostPreviewURL('sess-1', 'IMG_0001.jpg', 3)).toBe(
      `media://preview/sess-1/IMG_0001.jpg?maxDimensionPx=${SCREEN_PREVIEW_MAX_DIMENSION_PX}&v=3`,
    );
  });

  test('uses screen-sized previews only for fit-to-screen photos on a Prism Host', () => {
    expect(shouldUseHostPreview({ entryKind: 'image', isHost: true, wantsOriginal: false })).toBe(
      true,
    );
    expect(shouldUseHostPreview({ entryKind: 'image', isHost: true, wantsOriginal: true })).toBe(
      false,
    );
    expect(shouldUseHostPreview({ entryKind: 'video', isHost: true, wantsOriginal: false })).toBe(
      false,
    );
    expect(shouldUseHostPreview({ entryKind: 'image', isHost: false, wantsOriginal: false })).toBe(
      false,
    );
  });
});
