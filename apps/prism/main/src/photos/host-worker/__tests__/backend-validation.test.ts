import { HostWorkerBackend } from '#photos/host-worker/backend';
import type { HostCatalogStore } from '#photos/host-worker/catalog-store';
import type { HostEdits } from '#photos/host-worker/host-edits';
import type { PinnedOriginals } from '#photos/host-worker/pinned-originals/pinned-originals';
import type { HostSyncClient } from '#photos/host-worker/sync-client';
import type { HostThumbnailStreamer } from '#photos/host-worker/thumbnail-stream';
import type { HostViews } from '#photos/host-worker/views';
import { serve } from '@prism/shared';
import { describe, expect, test, vi } from 'vitest';

function makeHostBackend() {
  const forbidden = vi.fn(() => Promise.reject(new Error('Should not be called.')));
  const backend = new HostWorkerBackend({
    catalogStore: {
      findEntry: forbidden,
      setExcludedFolders: () => Promise.resolve(),
      withCatalog: forbidden,
    } as unknown as HostCatalogStore,
    edits: { addFiles: forbidden, rate: forbidden, rename: forbidden } as unknown as HostEdits,
    hosts: { close: () => null, locate: forbidden },
    libraryName: 'Family Photos',
    pinned: {
      copies: { copyOf: forbidden, originalToShow: forbidden },
      setFolderPinned: forbidden,
    } as unknown as PinnedOriginals,
    syncClient: {} as HostSyncClient,
    thumbnails: { findCachedThumbnail: forbidden } as unknown as HostThumbnailStreamer,
    views: {} as HostViews,
  });
  return { backend, forbidden };
}

const METHODS: [string, ...unknown[]][] = [
  ['addFiles', ['/tmp/photo.jpg']],
  ['locateOriginal'],
  ['cachedThumbnail'],
  ['originalToShow', 'full'],
  ['pinnedCopy'],
  ['setFolderPinned', true],
  ['getFolderState'],
  ['getEntry'],
  ['rate', 4],
  ['readFileInfo'],
  ['readAdjustments'],
  ['rename', 'other.jpg'],
];

const BAD_IDS = [42, null, {}, '../outside/secret.jpg'] as const;

describe('HostWorkerBackend validates IDs before HiddenGuard checks', () => {
  test.for(
    METHODS.flatMap(([method, ...rest]) =>
      BAD_IDS.map((id): [string, unknown[]] => [method, [id, ...rest]]),
    ),
  )(
    '%s %j rejects with a validation error while hidden folders are locked',
    async ([method, args]) => {
      const { backend, forbidden } = makeHostBackend();
      await backend.setExcludedFolders(['Private']);

      const response = await serve(backend, { args, id: 1, method });
      expect(response).toMatchObject({
        error: expect.stringMatching(/nonempty string|inside the library/u),
        id: 1,
        kind: 'error',
      });
      expect(forbidden).not.toHaveBeenCalled();
    },
  );
});
