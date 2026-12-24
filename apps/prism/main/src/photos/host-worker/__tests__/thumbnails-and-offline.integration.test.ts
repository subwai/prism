import type { HostWorkerConfig } from '#photos/host-config';
import { startLoopbackHost } from '#photos/host-worker/__tests__/loopback-host';
import { testHostEdits, testPinnedOriginals } from '#photos/host-worker/__tests__/loopback-wire';
import { HostWorkerBackend } from '#photos/host-worker/backend';
import { HostCatalogStore } from '#photos/host-worker/catalog-store';
import { LibraryHosts } from '#photos/host-worker/library-hosts';
import { HostSyncClient } from '#photos/host-worker/sync-client';
import { HostThumbnailStreamer } from '#photos/host-worker/thumbnail-stream';
import { HostViews } from '#photos/host-worker/views';
import { Catalog } from '@prism/catalog';
import { listedThumbnailKey, storeThumbnailBytes, thumbnailCache } from '@prism/media';
import {
  emptyFilter,
  type PhotoEntry,
  type ThumbnailUpdate,
  treeListingFromText,
  type ViewSpec,
} from '@prism/shared';
import { encodeBinaryFrame } from '@prism/sync';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { describe, expect, it, onTestFinished } from 'vitest';

async function tempDirectory(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'prism-host-thumbs-'));
  onTestFinished(() => rm(dir, { force: true, recursive: true }));
  return dir;
}

function makePhoto(id: string, inode: string): PhotoEntry {
  const lastSlash = id.lastIndexOf('/');
  const parentId = lastSlash === -1 ? '.' : id.slice(0, lastSlash);
  const name = lastSlash === -1 ? id : id.slice(lastSlash + 1);
  return {
    id,
    kind: 'image',
    metadata: { accessedMs: 1000, createdMs: 1000, inode, modifiedMs: 5000, size: 8192 },
    name,
    parentId,
  };
}

function makeFolder(id: string, inode: string): PhotoEntry {
  return {
    id,
    kind: 'directory',
    metadata: { accessedMs: 1000, createdMs: 1000, inode, modifiedMs: 5000, size: 0 },
    name: id,
    parentId: '.',
  };
}

function allMediaSpec(): ViewSpec {
  return {
    descending: false,
    directoryId: '.',
    filter: emptyFilter(),
    recursive: true,
    search: '',
    show: 'media',
    sort: 'name',
    suggesting: false,
  };
}

describe('host-worker thumbnail streaming, fast-scroll cancel, and offline browsing', () => {
  it('streams only uncached thumbnails in screen order, cancels stale streams on scroll, and browses offline', async () => {
    const dir = await tempDirectory();
    const host = await startLoopbackHost(dir);
    let hostClosed = false;
    onTestFinished(async () => {
      if (!hostClosed) {
        await host.close();
      }
    });

    host.catalog.write({
      entries: [
        makeFolder('Album', '1'),
        makePhoto('Album/cached.jpg', '101'),
        makePhoto('Album/first.jpg', '102'),
        makePhoto('Album/second.jpg', '103'),
        makePhoto('Album/third.jpg', '104'),
      ],
      kind: 'list',
    });
    host.catalog.write({ folderId: '.', kind: 'markIndexed' });
    host.catalog.write({ folderId: 'Album', kind: 'markIndexed' });
    await host.catalog.committed();
    await host.rebuildSnapshot();

    const cacheDir = path.join(dir, 'thumbs');
    const cache = thumbnailCache(cacheDir);
    const cachedKey = listedThumbnailKey(
      { file: 'Album/cached.jpg', inode: '101', modifiedMs: 5000, size: 8192 },
      false,
    );
    await storeThumbnailBytes(cache, cachedKey, Buffer.from('already-cached-webp'));

    const clientCatalogFile = path.join(dir, 'client.db');
    const catalogStore = new HostCatalogStore({
      catalogFile: clientCatalogFile,
      connect: (files, root) => Catalog.inProcess(files, root, { views: true }),
    });
    const views = new HostViews(catalogStore);

    const synced = Promise.withResolvers<boolean>();
    const config: HostWorkerConfig = {
      addresses: { custom: null, local: '127.0.0.1', public: null },
      cacheDirectory: cacheDir,
      catalogFile: clientCatalogFile,
      deviceRole: 'owner',
      displayName: 'Studio Host',
      fingerprint: host.hostIdentity.fingerprint,
      hostId: 'host-thumbs',
      hostRole: 'primary',
      identityFile: path.join(dir, 'unused.json'),
      libraryId: host.libraryId,
      libraryName: 'Studio',
      otherHosts: [],
      port: host.port,
      prismVersion: '0.20.3',
    };
    const syncClient = new HostSyncClient({
      catalogStore,
      clientIdentity: host.clientIdentity,
      config,
      initialBackoffMs: 100,
      maxBackoffMs: 200,
      onCatalogUpdated: async () => {
        await views.reloadAfterCatalogSwap();
        synced.resolve(true);
      },
    });

    const receivedThumbnails: ThumbnailUpdate[] = [];
    const hosts = new LibraryHosts({
      clientIdentity: host.clientIdentity,
      config,
      syncClient,
    });
    const thumbnails = new HostThumbnailStreamer({
      cache,
      catalogStore,
      getHost: () => hosts.current(),
      sendThumbnail: (update) => receivedThumbnails.push(update),
    });
    const backend = new HostWorkerBackend({
      catalogStore,
      edits: testHostEdits({ catalogStore, views }),
      hosts,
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

    syncClient.start();
    await synced.promise;

    // 1. Pre-cached thumbnail is skipped; only uncached entries are requested in screen order.
    // Even if the host sends an unexpected wire `thumbnailKey`, the client stores under its own
    // computed hex key so cache lookups stay consistent and path traversal is impossible.
    host.control.onThumbnailStream = async (items, _request, response) => {
      const frames = items.map((item) => {
        const bytes = Buffer.from(`webp:${item.entry}`, 'utf8');
        return encodeBinaryFrame(
          {
            byteLength: bytes.byteLength,
            contentType: 'image/webp',
            entry: item.entry,
            kind: 'thumbnail',
            thumbnailKey: '../../untrusted-wire-key',
          },
          bytes,
        );
      });
      await response.sendStream(200, Readable.from(frames), {
        'content-type': 'application/octet-stream',
      });
    };

    await backend.reportScreenContents({
      foldersToRead: [],
      shown: ['Album/cached.jpg', 'Album/second.jpg', 'Album/first.jpg'],
      views: [],
    });
    await thumbnails.whenIdle();

    expect(host.thumbnailRequests).toHaveLength(1);
    const requestedEntries = host.thumbnailRequests[0]?.map((item) => item.entry) ?? [];
    const second = await backend.locateOriginal('Album/second.jpg');
    const first = await backend.locateOriginal('Album/first.jpg');
    expect(requestedEntries).toEqual([second?.entry, first?.entry]);
    expect(receivedThumbnails.map((update) => update.entryId)).toEqual([
      'Album/second.jpg',
      'Album/first.jpg',
    ]);
    expect(receivedThumbnails.every((update) => update.status === 'ready')).toBe(true);

    // Streamed thumbnails are now stored in the local 5 GB cache and found with zero network calls.
    expect(await backend.cachedThumbnail('Album/first.jpg')).not.toBeNull();
    expect(await backend.cachedThumbnail('Album/second.jpg')).not.toBeNull();

    // 2. Fast scroll cancels the previous screen's slow HTTP/2 stream immediately.
    const slowStreamStarted = Promise.withResolvers<boolean>();
    const slowStreamAborted = Promise.withResolvers<boolean>();
    let streamCalls = 0;
    host.control.onThumbnailStream = async (items, request, response) => {
      streamCalls += 1;
      if (streamCalls === 1) {
        slowStreamStarted.resolve(true);
        const stalled = new Readable({
          destroy(error, callback) {
            slowStreamAborted.resolve(true);
            callback(error);
          },
          read() {
            // Holds stream open until scrolled away.
          },
        });
        request.signal.addEventListener('abort', () => stalled.destroy(), { once: true });
        await response.sendStream(200, stalled, { 'content-type': 'application/octet-stream' });
        return;
      }
      const frames = items.map((item) => {
        const bytes = Buffer.from(`scrolled:${item.entry}`, 'utf8');
        return encodeBinaryFrame(
          {
            byteLength: bytes.byteLength,
            contentType: 'image/webp',
            entry: item.entry,
            kind: 'thumbnail',
            thumbnailKey: item.thumbnailKey,
          },
          bytes,
        );
      });
      await response.sendStream(200, Readable.from(frames), {
        'content-type': 'application/octet-stream',
      });
    };

    // Reset cache lookup for first.jpg by requesting third.jpg (uncached) on screen A...
    await backend.reportScreenContents({
      foldersToRead: [],
      shown: ['Album/third.jpg'],
      views: [],
    });
    await slowStreamStarted.promise;

    // ...and immediately scroll away before third.jpg finishes streaming.
    const offlineNotified = Promise.withResolvers<boolean>();
    syncClient.onStatusChange((status) => {
      if (status.kind === 'offline') {
        offlineNotified.resolve(true);
      }
    });
    await backend.reportScreenContents({
      foldersToRead: [],
      shown: ['Album/cached.jpg'],
      views: [],
    });
    await slowStreamAborted.promise;

    // 3. Shut down the host completely: browsing local catalog & cached thumbnails stays instant.
    hostClosed = true;
    await host.close();
    await offlineNotified.promise;
    expect(syncClient.activity().offline).toBe(true);

    const tree = treeListingFromText(await backend.listWholeTree());
    const treeIds = tree.folders.flatMap(([, subfolders]) => subfolders.map(([id]) => id));
    expect(treeIds).toContain('Album');
    const view = await backend.openView(allMediaSpec());
    expect(view.count).toBe(4);
    const rows = await backend.viewRows(view.viewId, view.version, 0, 10);
    expect(rows?.map((row) => row.id)).toEqual([
      'Album/cached.jpg',
      'Album/first.jpg',
      'Album/second.jpg',
      'Album/third.jpg',
    ]);
    expect(await backend.cachedThumbnail('Album/cached.jpg')).toBe(cachedKey);
    expect(await backend.cachedThumbnail('Album/first.jpg')).not.toBeNull();
    expect(await backend.locateOriginal('Album/first.jpg')).toEqual(first);
  });
});
