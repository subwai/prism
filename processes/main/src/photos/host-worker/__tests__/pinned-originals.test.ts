import {
  type LoopbackHostFixture,
  startLoopbackHost,
} from '#photos/host-worker/__tests__/loopback-host';
import {
  makeLoopbackConfig,
  makeTestEntry,
  testTempDirectory,
} from '#photos/host-worker/__tests__/loopback-wire';
import { HostCatalogStore } from '#photos/host-worker/catalog-store';
import type { CatalogSyncUpdate } from '#photos/host-worker/catalog-sync';
import { copiesFolderBeside } from '#photos/host-worker/pinned-originals/copies-folder';
import { MINIMUM_FREE_BYTES } from '#photos/host-worker/pinned-originals/download-files';
import { PinnedOriginals } from '#photos/host-worker/pinned-originals/pinned-originals';
import { HostSyncClient } from '#photos/host-worker/sync-client';
import { Catalog } from '@prism/catalog';
import type { PhotoEntry } from '@prism/shared';
import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, onTestFinished, test } from 'vitest';

const PLAIN_FILE = { modifiedMs: 2000, size: 4096 };

/** A photo or video of `size` bytes, modified at `modifiedMs`. */
function media(id: string, inode: string, file = PLAIN_FILE): PhotoEntry {
  const entry = makeTestEntry(id, id.endsWith('.mov') ? 'video' : 'image', inode);
  return { ...entry, metadata: { accessedMs: 1000, createdMs: 1000, inode, ...file } };
}

/** The bytes the loopback host sends for an original: its entry number, `size` times. */
function originalBytes(entry: number, size: number): Buffer {
  return Buffer.alloc(size, entry % 256);
}

/**
 * A host library synced to a client catalog, with pinned originals over the worker's connection,
 * as the host worker wires them. `freeBytes` stands for this Mac's free disk space.
 */
async function pinnedLibrary(options: { entries: PhotoEntry[]; freeBytes?: number }) {
  const dir = await testTempDirectory('prism-pinned-');
  const host = await startLoopbackHost(dir);
  onTestFinished(() => host.close());
  host.catalog.write({ entries: options.entries, kind: 'list' });
  await host.catalog.committed();
  await host.rebuildSnapshot();

  const catalogFile = path.join(dir, 'client-host.db');
  const catalogStore = new HostCatalogStore({
    catalogFile,
    connect: (files, root) => Catalog.inProcess(files, root, { views: false }),
  });
  const updates: ((update: CatalogSyncUpdate) => void)[] = [];
  let pinned: PinnedOriginals | null = null;
  const syncClient = new HostSyncClient({
    catalogStore,
    clientIdentity: host.clientIdentity,
    config: makeLoopbackConfig({
      cacheDirectory: path.join(dir, 'thumbs'),
      catalogFile,
      fingerprint: host.hostIdentity.fingerprint,
      identityFile: path.join(dir, 'unused.json'),
      libraryId: host.libraryId,
      port: host.port,
    }),
    initialBackoffMs: 50,
    onCatalogUpdated: (update) => {
      pinned?.catalogUpdated(update);
      for (const resolve of updates.splice(0)) {
        resolve(update);
      }
      return Promise.resolve();
    },
  });
  const nextUpdate = () =>
    new Promise<CatalogSyncUpdate>((resolve) => {
      updates.push(resolve);
    });
  const firstSync = nextUpdate();
  syncClient.start();
  await firstSync;

  pinned = new PinnedOriginals({
    catalogFile,
    catalogStore,
    freeBytes: () => Promise.resolve(options.freeBytes ?? Number.MAX_SAFE_INTEGER),
    getClient: () => syncClient.getClient(),
  });
  const started = pinned;
  onTestFinished(async () => {
    started.close();
    await syncClient.close();
    await catalogStore.close();
  });
  await started.start();
  await started.whenIdle();
  return { copies: copiesFolderBeside(catalogFile), host, nextUpdate, pinned: started };
}

/** Has the loopback host send each original with the size its catalog lists. */
function serveOriginals(host: LoopbackHostFixture, sizes: Record<number, number>): void {
  host.control.originalBytes = (entry) => originalBytes(entry, sizes[entry] ?? 4096);
}

async function entryNumberOf(host: LoopbackHostFixture, id: string): Promise<number> {
  const number = await host.catalog.call('entryNumber', id);
  if (number === null) {
    throw new Error(`No entry at ${id}.`);
  }
  return number;
}

describe('pinned originals', () => {
  test('pinning a folder downloads its photos and videos, and unpinning deletes them', async () => {
    const { copies, host, pinned } = await pinnedLibrary({
      entries: [
        makeTestEntry('Trips', 'directory', '10'),
        media('Trips/beach.jpg', '11'),
        media('Trips/clip.mov', '12'),
        makeTestEntry('Trips/notes.txt', 'file', '13'),
        makeTestEntry('Work', 'directory', '20'),
        media('Work/desk.jpg', '21'),
      ],
    });
    serveOriginals(host, {});
    const nothing = { heldBytes: 0, heldFiles: 0, wantedBytes: 0, wantedFiles: 0 };
    expect(pinned.activity()).toEqual({ counts: nothing, folders: [], phase: 'idle', wait: null });

    await pinned.setFolderPinned('Trips', true);
    await pinned.whenIdle();

    const beach = path.join(copies, 'Trips', 'beach.jpg');
    const beachNumber = await entryNumberOf(host, 'Trips/beach.jpg');
    expect(await readFile(beach)).toEqual(originalBytes(beachNumber, 4096));
    expect((await stat(beach)).mtimeMs).toBe(2000);
    await expect(stat(path.join(copies, 'Trips', 'clip.mov'))).resolves.toBeTruthy();
    // Only photos and videos are kept, and only in the pinned folder.
    await expect(stat(path.join(copies, 'Trips', 'notes.txt'))).rejects.toThrow();
    await expect(stat(path.join(copies, 'Work'))).rejects.toThrow();
    expect(pinned.activity()).toEqual({
      counts: { heldBytes: 8192, heldFiles: 2, wantedBytes: 8192, wantedFiles: 2 },
      folders: ['Trips'],
      phase: 'idle',
      wait: null,
    });
    expect(await pinned.copies.copyOf('Trips/beach.jpg')).toEqual({ file: beach, isCurrent: true });
    expect(await pinned.copies.copyOf('Work/desk.jpg')).toBeNull();

    await pinned.setFolderPinned('Trips', false);
    await pinned.whenIdle();
    await expect(stat(path.join(copies, 'Trips'))).rejects.toThrow();
    expect(pinned.activity().counts).toEqual(nothing);
  });

  test('after the host changes a photo, only the folders whose photos changed are read again', async () => {
    const { copies, host, nextUpdate, pinned } = await pinnedLibrary({
      entries: [
        makeTestEntry('Trips', 'directory', '10'),
        media('Trips/beach.jpg', '11'),
        makeTestEntry('Work', 'directory', '20'),
        media('Work/desk.jpg', '21'),
      ],
    });
    serveOriginals(host, {});
    await pinned.setFolderPinned('.', true);
    await pinned.whenIdle();
    expect(host.originalRequests).toHaveLength(2);

    // A stray file a full pass would delete, which a pass of the changed folder never sees.
    const stray = path.join(copies, 'Work', 'stray.partial');
    await writeFile(stray, 'left over');

    // A rating written into the photo on the host changes its size and time.
    const beachNumber = await entryNumberOf(host, 'Trips/beach.jpg');
    serveOriginals(host, { [beachNumber]: 5000 });
    host.catalog.write({
      entries: [media('Trips/beach.jpg', '11', { modifiedMs: 3000, size: 5000 })],
      kind: 'list',
    });
    await host.catalog.committed();
    const caughtUp = nextUpdate();
    const hostMeta = await host.catalog.call('catalogMeta');
    await host.pushEvent({
      catalogEpoch: hostMeta?.epoch ?? '',
      detailsOnly: false,
      kind: 'catalog-changed',
      latestChangeNumber: hostMeta?.changeNumber ?? 0,
      libraryId: host.libraryId,
      timestampMs: Date.now(),
    });
    expect((await caughtUp).kind).toBe('catchUp');
    await pinned.whenIdle();

    expect(host.originalRequests.slice(2)).toEqual([beachNumber]);
    expect((await stat(path.join(copies, 'Trips', 'beach.jpg'))).size).toBe(5000);
    await expect(stat(stray)).resolves.toBeTruthy();
    expect(pinned.activity().counts).toEqual({
      heldBytes: 9096,
      heldFiles: 2,
      wantedBytes: 9096,
      wantedFiles: 2,
    });
  });

  test('downloads wait while the host can’t read its library or the disk is nearly full', async () => {
    const entries = [makeTestEntry('Trips', 'directory', '10'), media('Trips/beach.jpg', '11')];
    const offline = await pinnedLibrary({ entries });
    // No originals set: the loopback host answers as one whose library is offline.
    await offline.pinned.setFolderPinned('Trips', true);
    await offline.pinned.whenIdle();
    expect(offline.pinned.activity()).toMatchObject({
      counts: { heldFiles: 0, wantedFiles: 1 },
      wait: { kind: 'host-offline' },
    });

    const full = await pinnedLibrary({ entries, freeBytes: MINIMUM_FREE_BYTES });
    serveOriginals(full.host, {});
    await full.pinned.setFolderPinned('Trips', true);
    await full.pinned.whenIdle();
    expect(full.pinned.activity().wait).toEqual({
      kind: 'disk-nearly-full',
      minimumFreeBytes: MINIMUM_FREE_BYTES,
    });
    expect(full.host.originalRequests).toEqual([]);
  });

  test('a file this Mac added and the host filed into a pinned folder becomes its copy', async () => {
    const { copies, host, pinned } = await pinnedLibrary({
      entries: [makeTestEntry('Trips', 'directory', '10'), media('Trips/added.jpg', '11')],
    });
    await pinned.setFolderPinned('Trips', true);
    await pinned.whenIdle();

    const added = path.join(path.dirname(copies), 'added-copy.jpg');
    await writeFile(added, Buffer.alloc(4096, 7));
    const add = { folderPath: 'Trips', localPath: added, name: 'added.jpg', opId: 'op-1' };
    expect(await pinned.keepAddedFile({ ...add, size: 10 })).toBe(false);
    expect(await pinned.keepAddedFile({ ...add, size: 4096 })).toBe(true);

    const kept = path.join(copies, 'Trips', 'added.jpg');
    expect(await readFile(kept)).toEqual(Buffer.alloc(4096, 7));
    expect(await pinned.copies.copyOf('Trips/added.jpg')).toEqual({ file: kept, isCurrent: true });
    await expect(stat(added)).rejects.toThrow();
    expect(host.originalRequests).toEqual([await entryNumberOf(host, 'Trips/added.jpg')]);
  });
});
