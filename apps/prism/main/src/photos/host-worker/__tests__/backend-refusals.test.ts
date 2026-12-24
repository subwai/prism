import type { HostWorkerConfig } from '#photos/host-config';
import { testHostEdits, testPinnedOriginals } from '#photos/host-worker/__tests__/loopback-wire';
import { HostWorkerBackend } from '#photos/host-worker/backend';
import { HostCatalogStore } from '#photos/host-worker/catalog-store';
import { HOST_TRASH_ERROR } from '#photos/host-worker/host-refusals';
import { HostSyncClient } from '#photos/host-worker/sync-client';
import { HostThumbnailStreamer } from '#photos/host-worker/thumbnail-stream';
import { HostViews } from '#photos/host-worker/views';
import { Catalog } from '@prism/catalog';
import { thumbnailCache } from '@prism/media';
import type { TrashChoices } from '@prism/shared';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';

const READ_ONLY = 'This host shares the library for viewing.';

const SAMPLE_TRASH_CHOICES: TrashChoices = {
  decisions: {},
  defaults: { conflict: 'keep', empty: 'keep', inside: 'keep', leftover: 'keep' },
  depth: 'direct',
};

async function tempDirectory(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'prism-host-refusals-'));
  onTestFinished(() => rm(dir, { force: true, recursive: true }));
  return dir;
}

describe('a host library’s refusals', () => {
  it('rejects every edit with why the library is read-only, and what a host can’t do yet', async () => {
    const dir = await tempDirectory();
    const catalogFile = path.join(dir, 'readonly.db');
    const cacheDir = path.join(dir, 'thumbs');
    const catalogStore = new HostCatalogStore({
      catalogFile,
      connect: (files, root) => Catalog.inProcess(files, root, { views: true }),
    });
    const views = new HostViews(catalogStore);
    const config: HostWorkerConfig = {
      addresses: { custom: null, local: '127.0.0.1', public: null },
      cacheDirectory: cacheDir,
      catalogFile,
      displayName: 'Read-Only Host',
      editing: { kind: 'allowed' },
      fingerprint: 'sha256:00',
      hostId: 'host-ro',
      identityFile: path.join(dir, 'id.json'),
      libraryId: 'lib-ro',
      libraryName: 'Read-Only Library',
      otherHosts: [],
      port: 8443,
      prismVersion: '0.20.3',
    };
    const syncClient = new HostSyncClient({
      catalogStore,
      config,
      onCatalogUpdated: () => Promise.resolve(),
    });
    const thumbnails = new HostThumbnailStreamer({
      cache: thumbnailCache(cacheDir),
      catalogStore,
      getHost: () => null,
      sendThumbnail: () => null,
    });
    const backend = new HostWorkerBackend({
      catalogStore,
      edits: testHostEdits({
        catalogStore,
        editing: { kind: 'read-only', reason: READ_ONLY },
        views,
      }),
      hosts: { close: () => null, locate: () => Promise.reject(new Error('No host.')) },
      libraryName: 'Family Photos',
      pinned: testPinnedOriginals({ catalogStore }),
      syncClient,
      thumbnails,
      views,
    });
    onTestFinished(async () => {
      thumbnails.close();
      await syncClient.close();
      views.closeAll();
      await catalogStore.close();
    });

    await expect(backend.rate('photo.jpg', 5)).rejects.toThrow(READ_ONLY);
    await expect(backend.rename('photo.jpg', 'renamed.jpg')).rejects.toThrow(READ_ONLY);
    await expect(backend.trashView('v1', 1, SAMPLE_TRASH_CHOICES, 'prism')).rejects.toThrow(
      READ_ONLY,
    );
    await expect(backend.addFiles('.', [path.join(dir, 'new.jpg')])).rejects.toThrow(READ_ONLY);
    // Prism's Trash on a host isn't offered here yet, and deleting for good is never a note.
    await expect(backend.undoTrash('run-1')).rejects.toThrow(HOST_TRASH_ERROR);
    await expect(backend.putBackTrashBatch('batch-1')).rejects.toThrow(HOST_TRASH_ERROR);
    await expect(backend.deleteTrashBatch('batch-1')).rejects.toThrow(/for good/u);
    await expect(backend.emptyPrismTrash()).rejects.toThrow(/for good/u);
    await expect(backend.forgetDetails()).rejects.toThrow(/reads its photos’ details/u);
    // With nothing pinned, this Mac keeps no copy to show or convert.
    expect(await backend.pinnedCopy('photo.jpg')).toBeNull();
    await expect(backend.convertedOriginal('photo.heic')).rejects.toThrow(/keeps no copy/u);
    expect(await backend.prismTrash()).toBeNull();
    expect(await backend.getTrashLocation()).toEqual({
      destination: 'prism',
      share: 'Family Photos',
    });
  });
});
