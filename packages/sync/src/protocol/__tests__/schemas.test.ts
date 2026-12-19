import {
  buildOriginalPath,
  buildPreviewPath,
  CatalogChangesRequestSchema,
  CatalogChangesResponseSchema,
  CHANGE_FORMAT_VERSION,
  DEFAULT_PREVIEW_DIMENSION_PX,
  DEVICE_ROLES,
  HOST_API_VERSION,
  HostActivitySchema,
  type HostCapabilities,
  HostEventSchema,
  HostFolderBrowseResponseSchema,
  HostStatusSchema,
  MAX_CATALOG_CHANGE_PAGE,
  PairingFinishResponseSchema,
  PairingStartRequestSchema,
  parseProtocolMessage,
  PreviewRequestSchema,
  ProtocolValidationError,
  safeParseProtocolMessage,
  SNAPSHOT_FORMAT_VERSION,
  SnapshotMetadataSchema,
  ThumbnailFrameHeaderSchema,
  ThumbnailStreamRequestSchema,
} from '#protocol';
import { JOB_KINDS, type JobKind } from '@prism/shared';
import { describe, expect, it } from 'vitest';

const SAMPLE_CAPABILITIES: HostCapabilities = {
  apiVersions: [HOST_API_VERSION],
  catalogEpoch: 'epoch-1',
  catalogMigrations: ['0001_init'],
  changeFormats: [CHANGE_FORMAT_VERSION],
  hostRole: 'read-only',
  libraryId: 'lib-1',
  noteFormats: [],
  prismVersion: '0.21.0',
  snapshotFormats: [SNAPSHOT_FORMAT_VERSION],
};

describe('Phase 1 endpoint schemas', () => {
  it('validates host status, pairing payloads, folder browsing, and snapshot metadata', () => {
    expect(DEVICE_ROLES).toEqual(['owner', 'member', 'viewer']);

    const status = parseProtocolMessage(HostStatusSchema, {
      capabilities: SAMPLE_CAPABILITIES,
      catalogEpoch: 'epoch-abc',
      diskSpace: { freeBytes: 500_000_000, totalBytes: 1_000_000_000 },
      hostId: 'host-1',
      latestChangeNumber: 42,
      libraryId: 'lib-1',
      libraryOnline: true,
      name: 'Living Room NAS',
      pairedDeviceCount: 2,
      pairingOpen: false,
      publicAddress: null,
      role: 'read-only',
    });
    expect(status.latestChangeNumber).toBe(42);
    expect(status.lanMacAddress).toBeUndefined();

    const statusWithMac = parseProtocolMessage(HostStatusSchema, {
      capabilities: SAMPLE_CAPABILITIES,
      catalogEpoch: 'epoch-abc',
      diskSpace: null,
      hostId: 'host-1',
      lanMacAddress: 'AA-BB-CC-DD-EE-FF',
      latestChangeNumber: 42,
      libraryId: 'lib-1',
      libraryOnline: true,
      name: 'Living Room NAS',
      pairedDeviceCount: 2,
      pairingOpen: false,
      publicAddress: null,
      role: 'read-only',
    });
    expect(statusWithMac.lanMacAddress).toBe('aa:bb:cc:dd:ee:ff');

    const pairStart = parseProtocolMessage(PairingStartRequestSchema, {
      clientPakeMessageBase64: 'AAAA',
      clientPublicKeyDerBase64: 'BBBB',
      deviceId: 'mac-1',
      deviceName: 'Adam MacBook',
    });
    expect(pairStart.deviceName).toBe('Adam MacBook');

    const pairFinish = parseProtocolMessage(PairingFinishResponseSchema, {
      capabilities: SAMPLE_CAPABILITIES,
      hostFingerprint: 'sha256:abcd',
      hostId: 'host-1',
      hostName: 'NAS',
      hostPublicKeyDerBase64: 'CCCC',
      lanMacAddress: null,
      role: 'owner',
    });
    expect(pairFinish.role).toBe('owner');
    expect(pairFinish.lanMacAddress).toBeNull();

    const browse = parseProtocolMessage(HostFolderBrowseResponseSchema, {
      currentPath: '/Volumes',
      entries: [{ hasSubfolders: true, name: 'Photos', path: '/Volumes/Photos', readable: true }],
      parentPath: '/',
    });
    expect(browse.entries).toHaveLength(1);

    const snapshot = parseProtocolMessage(SnapshotMetadataSchema, {
      catalogEpoch: 'epoch-abc',
      changeNumber: 1200,
      compressedBytes: 170_000_000,
      compression: 'zstd',
      createdMs: 1_700_000_000_000,
      formatVersion: 1,
      libraryId: 'lib-1',
      migrations: ['0001_init'],
      rawBytes: 866_000_000,
      sha256: 'deadbeef',
    });
    expect(snapshot.compression).toBe('zstd');
  });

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

  it('validates host activity, live events, thumbnail streaming, and screen-sized previews', () => {
    const jobs = Object.fromEntries(
      JOB_KINDS.map((kind) => [kind, { running: 0, waiting: 0 }]),
    ) as Record<JobKind, { running: number; waiting: number }>;

    const activity = parseProtocolMessage(HostActivitySchema, {
      connectedClients: 1,
      details: { photos: 100, read: 50, unreadable: 1 },
      jobs,
      lastCheck: null,
      offline: false,
      packedThumbnails: { built: 50, total: 100 },
      snapshotBuilding: false,
      updatedMs: 1_700_000_000_000,
      waitingForLaunchCheck: false,
      walk: { found: 20, fullRead: false, looked: 10 },
    });

    const event = parseProtocolMessage(HostEventSchema, {
      activity,
      kind: 'activity',
    });
    expect(event.kind).toBe('activity');

    const versionPush = parseProtocolMessage(HostEventSchema, {
      catalogEpoch: 'epoch-1',
      detailsOnly: false,
      kind: 'catalog-changed',
      latestChangeNumber: 55,
      libraryId: 'lib-1',
      timestampMs: 1_700_000_001_000,
    });
    expect(versionPush.kind).toBe('catalog-changed');

    const thumbReq = parseProtocolMessage(ThumbnailStreamRequestSchema, {
      items: [{ entry: 10, priority: 'visible', thumbnailKey: 'k10' }],
      maxInFlightBytes: 2 * 1024 * 1024,
    });
    expect(thumbReq.items).toHaveLength(1);

    const thumbHeader = parseProtocolMessage(ThumbnailFrameHeaderSchema, {
      byteLength: 11_700,
      contentType: 'image/webp',
      entry: 10,
      kind: 'thumbnail',
      thumbnailKey: 'k10',
    });
    expect(thumbHeader.kind).toBe('thumbnail');

    const previewReq = parseProtocolMessage(PreviewRequestSchema, {
      entry: 10,
      format: 'webp',
      maxDimensionPx: DEFAULT_PREVIEW_DIMENSION_PX,
    });
    expect(previewReq.maxDimensionPx).toBe(2560);
    expect(buildPreviewPath(10, { format: 'webp', maxDimensionPx: 2560 })).toBe(
      '/api/v1/previews/10?maxDimensionPx=2560&format=webp',
    );
    expect(buildOriginalPath(10)).toBe('/api/v1/originals/10');
  });
});
