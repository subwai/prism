import { HostWorkerBackend } from '#photos/host-worker/backend';
import type { HostCatalogStore } from '#photos/host-worker/catalog-store';
import { HostEdits } from '#photos/host-worker/host-edits';
import { HOST_TRASH_ERROR } from '#photos/host-worker/host-refusals';
import type { PinnedOriginals } from '#photos/host-worker/pinned-originals/pinned-originals';
import type { HostSyncClient } from '#photos/host-worker/sync-client';
import type { HostThumbnailStreamer } from '#photos/host-worker/thumbnail-stream';
import type { HostViews } from '#photos/host-worker/views';
import type { TrashChoices } from '@prism/shared';
import { describe, expect, it } from 'vitest';

const READ_ONLY = 'This host shares the library for viewing.';

const SAMPLE_TRASH_CHOICES: TrashChoices = {
  decisions: {},
  defaults: { conflict: 'keep', empty: 'keep', inside: 'keep', leftover: 'keep' },
  depth: 'direct',
};

describe('a host library’s refusals', () => {
  it('rejects every edit with why the library is read-only, and what a host can’t do yet', async () => {
    const catalogStore = {} as HostCatalogStore;
    const views = {} as HostViews;
    const edits = new HostEdits({
      addedFilesFolder: '/unused/added',
      catalogStore,
      onOutboxChanged: () => null,
      readOnlyReason: () => READ_ONLY,
      readSigner: () => Promise.reject(new Error('Read-only edits never read a signer.')),
      views,
    });
    const pinned = {
      close: () => Promise.resolve(),
      copies: {
        copyOf: () => Promise.resolve(null),
        originalToShow: () => Promise.reject(new Error('This Mac keeps no copy of that photo.')),
      },
      setFolderPinned: () => Promise.resolve([]),
    } as unknown as PinnedOriginals;

    const backend = new HostWorkerBackend({
      catalogStore,
      edits,
      hosts: { close: () => null, locate: () => Promise.reject(new Error('No host.')) },
      libraryName: 'Family Photos',
      pinned,
      syncClient: {
        close: () => Promise.resolve(),
        refresh: () => null,
      } as unknown as HostSyncClient,
      thumbnails: { close: () => null, reset: () => null } as unknown as HostThumbnailStreamer,
      views,
    });

    await expect(backend.rate('photo.jpg', 5)).rejects.toThrow(READ_ONLY);
    await expect(backend.rename('photo.jpg', 'renamed.jpg')).rejects.toThrow(READ_ONLY);
    await expect(backend.trashView('v1', 1, SAMPLE_TRASH_CHOICES, 'prism')).rejects.toThrow(
      READ_ONLY,
    );
    await expect(backend.addFiles('.', ['/tmp/new.jpg'])).rejects.toThrow(READ_ONLY);
    // Prism's Trash on a host isn't offered here yet, and deleting for good is never a note.
    await expect(backend.undoTrash('run-1')).rejects.toThrow(HOST_TRASH_ERROR);
    await expect(backend.putBackTrashBatch('batch-1')).rejects.toThrow(HOST_TRASH_ERROR);
    await expect(backend.deleteTrashBatch('batch-1')).rejects.toThrow(/for good/u);
    await expect(backend.emptyPrismTrash()).rejects.toThrow(/for good/u);
    await expect(backend.forgetDetails()).rejects.toThrow(/reads its photos’ details/u);
    // With nothing pinned, this Mac keeps no copy to show or convert.
    expect(await backend.pinnedCopy('photo.jpg')).toBeNull();
    await expect(backend.originalToShow('photo.heic', 'full')).rejects.toThrow(/keeps no copy/u);
    expect(await backend.prismTrash()).toBeNull();
    expect(await backend.getTrashLocation()).toEqual({
      destination: 'prism',
      share: 'Family Photos',
    });
  });
});
