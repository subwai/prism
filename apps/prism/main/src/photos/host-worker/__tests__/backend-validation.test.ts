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
  const catalogStore = {
    findEntry: vi.fn(() => Promise.resolve(null)),
    setExcludedFolders: vi.fn(() => Promise.resolve()),
    withCatalog: vi.fn(() => Promise.reject(new Error('Catalog should not be called.'))),
  } as unknown as HostCatalogStore;

  const edits = {
    addFiles: vi.fn(() => Promise.reject(new Error('Edits should not be called.'))),
    rate: vi.fn(() => Promise.reject(new Error('Edits should not be called.'))),
    rename: vi.fn(() => Promise.reject(new Error('Edits should not be called.'))),
  } as unknown as HostEdits;

  const pinned = {
    close: () => Promise.resolve(),
    copies: {
      convertedCopy: vi.fn(() => Promise.reject(new Error('Pinned should not be called.'))),
      copyOf: vi.fn(() => Promise.reject(new Error('Pinned should not be called.'))),
    },
    setFolderPinned: vi.fn(() => Promise.reject(new Error('Pinned should not be called.'))),
  } as unknown as PinnedOriginals;

  const thumbnails = {
    close: () => null,
    findCachedThumbnail: vi.fn(() => Promise.reject(new Error('Thumbnails should not be called.'))),
    reset: () => null,
  } as unknown as HostThumbnailStreamer;

  const backend = new HostWorkerBackend({
    catalogStore,
    edits,
    hosts: { close: () => null, locate: vi.fn(() => Promise.reject(new Error('No host.'))) },
    libraryName: 'Family Photos',
    pinned,
    syncClient: {
      close: () => Promise.resolve(),
      refresh: () => null,
    } as unknown as HostSyncClient,
    thumbnails,
    views: {} as HostViews,
  });

  return { backend, catalogStore, edits, pinned, thumbnails };
}

describe('HostWorkerBackend validates IDs before HiddenGuard checks', () => {
  const cases: [string, unknown[]][] = [
    ['addFiles', [42, ['/tmp/photo.jpg']]],
    ['addFiles', ['../outside', ['/tmp/photo.jpg']]],
    ['locateOriginal', [null]],
    ['locateOriginal', ['../outside/secret.jpg']],
    ['cachedThumbnail', [42]],
    ['cachedThumbnail', ['../outside/secret.jpg']],
    ['convertedOriginal', [{}]],
    ['convertedOriginal', ['../outside/secret.jpg']],
    ['pinnedCopy', [null]],
    ['pinnedCopy', ['../outside/secret.jpg']],
    ['setFolderPinned', [42, true]],
    ['setFolderPinned', ['../outside', true]],
    ['getFolderState', [null]],
    ['getFolderState', ['../outside']],
    ['getEntry', [42]],
    ['getEntry', ['../outside/secret.jpg']],
    ['rate', [42, 4]],
    ['rate', [null, 4]],
    ['rate', ['../outside/secret.jpg', 4]],
    ['readFileInfo', [42]],
    ['readFileInfo', ['../outside/secret.jpg']],
    ['rename', [42, 'other.jpg']],
    ['rename', [null, 'other.jpg']],
    ['rename', ['../outside/secret.jpg', 'other.jpg']],
  ];

  test.for(cases)(
    '%s %j rejects with a validation error while hidden folders are locked',
    async ([method, args]) => {
      const { backend, catalogStore, edits, pinned, thumbnails } = makeHostBackend();
      await backend.setExcludedFolders(['Private']);

      const response = await serve(backend, { args, id: 1, method });
      expect(response).toMatchObject({
        error: expect.stringMatching(/nonempty string|inside the library/u),
        id: 1,
        kind: 'error',
      });
      expect(catalogStore.withCatalog).not.toHaveBeenCalled();
      expect(edits.rate).not.toHaveBeenCalled();
      expect(edits.rename).not.toHaveBeenCalled();
      expect(edits.addFiles).not.toHaveBeenCalled();
      expect(pinned.setFolderPinned).not.toHaveBeenCalled();
      expect(thumbnails.findCachedThumbnail).not.toHaveBeenCalled();
    },
  );
});
