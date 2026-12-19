/**
 * A host library synced to a client catalog over the loopback host, with pinned originals, for the
 * pinned-originals tests.
 */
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
import { PinnedOriginals } from '#photos/host-worker/pinned-originals/pinned-originals';
import { HostSyncClient } from '#photos/host-worker/sync-client';
import { Catalog } from '@prism/catalog';
import type { PhotoEntry } from '@prism/shared';
import path from 'node:path';
import { expect, onTestFinished } from 'vitest';

const PLAIN_FILE = { modifiedMs: 2000, size: 4096 };

/** A photo or video of `size` bytes, modified at `modifiedMs`. */
export function media(id: string, inode: string, file = PLAIN_FILE): PhotoEntry {
  const entry = makeTestEntry(id, id.endsWith('.mov') ? 'video' : 'image', inode);
  return { ...entry, metadata: { accessedMs: 1000, createdMs: 1000, inode, ...file } };
}

/** The bytes the loopback host sends for an original: its entry number, `size` times. */
export function originalBytes(entry: number, size: number): Buffer {
  return Buffer.alloc(size, entry % 256);
}

/**
 * A host library synced to a client catalog, with pinned originals over the worker's connection,
 * as the host worker wires them. `freeBytes` stands for this Mac's free disk space.
 */
export async function pinnedLibrary(options: { entries: PhotoEntry[]; freeBytes?: number }) {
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

  onTestFinished(async () => {
    await pinned?.close();
    await syncClient.close();
    await catalogStore.close();
  });
  /** Starts the pinned originals, as the host worker does as the library opens. */
  async function launch(): Promise<PinnedOriginals> {
    await pinned?.close();
    const launched = new PinnedOriginals({
      catalogFile,
      catalogStore,
      freeBytes: () => Promise.resolve(options.freeBytes ?? Number.MAX_SAFE_INTEGER),
      getClient: () => syncClient.getClient(),
    });
    pinned = launched;
    await launched.start();
    return launched;
  }
  /** Tells the client the host's catalog changed, and waits for it to catch up. */
  async function catchUp(): Promise<void> {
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
    await pinned?.whenIdle();
  }
  const started = await launch();
  await started.whenIdle();
  return { catchUp, copies: copiesFolderBeside(catalogFile), host, launch, pinned: started };
}

/** Has the loopback host send each original with the size its catalog lists. */
export function serveOriginals(host: LoopbackHostFixture, sizes: Record<number, number>): void {
  host.control.originalBytes = (entry) => originalBytes(entry, sizes[entry] ?? 4096);
}

export async function entryNumberOf(host: LoopbackHostFixture, id: string): Promise<number> {
  const number = await host.catalog.call('entryNumber', id);
  if (number === null) {
    throw new Error(`No entry at ${id}.`);
  }
  return number;
}
