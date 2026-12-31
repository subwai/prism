import {
  buildOriginalPath,
  buildPreviewPath,
  CatalogChangesRequestSchema,
  CatalogChangesResponseSchema,
  MAX_CATALOG_CHANGE_PAGE,
  parseProtocolMessage,
  ProtocolValidationError,
  safeParseProtocolMessage,
} from '#protocol';
import { describe, expect, it } from 'vitest';

describe('endpoint schemas', () => {
  it('enforces the 4096-row page limit on catalog change requests and validates change payloads', () => {
    expect(
      safeParseProtocolMessage(CatalogChangesRequestSchema, {
        catalogEpoch: 'epoch-1',
        limit: MAX_CATALOG_CHANGE_PAGE,
        sinceChangeNumber: 0,
      }).kind,
    ).toBe('valid');

    expect(() =>
      parseProtocolMessage(CatalogChangesRequestSchema, {
        catalogEpoch: 'epoch-1',
        limit: MAX_CATALOG_CHANGE_PAGE + 1,
        sinceChangeNumber: 0,
      }),
    ).toThrow(ProtocolValidationError);

    const response = parseProtocolMessage(CatalogChangesResponseSchema, {
      catalogEpoch: 'epoch-1',
      entries: [
        {
          accessedMs: null,
          approvalPercent: null,
          camera: 'Canon EOS R5',
          changeNumber: 10,
          covers: null,
          createdMs: 1000,
          detailsOnly: true,
          entry: 7,
          exif: '{}',
          exifRead: 1,
          hasEntries: null,
          hasSubfolders: null,
          kind: 1,
          lens: 'RF 50mm',
          likeCount: null,
          modifiedMs: 2000,
          name: 'IMG_0001.jpg',
          parent: 1,
          rating: 5,
          size: 2_200_000,
          tags: ['beach'],
          takenMs: 1500,
          viewCount: null,
        },
      ],
      folderRatings: [{ changeNumber: 11, path: '2025/Trips', rating: 4 }],
      folders: [{ changeNumber: 9, entry: 1, folder: 1, path: '2025/Trips' }],
      formatVersion: 1,
      fromChangeNumber: 0,
      hasMore: false,
      latestChangeNumber: 11,
      removed: [{ changeNumber: 11, removedMs: 3000, rowId: '99', table: 'entries' }],
      requiresSnapshot: false,
      toChangeNumber: 11,
    });
    expect(response.entries[0]?.detailsOnly).toBe(true);
    expect(response.folderRatings[0]?.rating).toBe(4);
  });

  it('builds preview and original paths', () => {
    expect(buildPreviewPath(10, { format: 'webp', maxDimensionPx: 2560 })).toBe(
      '/api/v1/previews/10?maxDimensionPx=2560&format=webp',
    );
    expect(buildPreviewPath(10, { full: true, unedited: true })).toBe(
      '/api/v1/previews/10?full=1&unedited=1',
    );
    expect(buildOriginalPath(10)).toBe('/api/v1/originals/10');
  });
});
