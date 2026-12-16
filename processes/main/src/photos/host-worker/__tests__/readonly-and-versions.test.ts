import { hostCandidateOrigins, parseHostWorkerConfig } from '#photos/host-config';
import { startLoopbackHost } from '#photos/host-worker/__tests__/loopback-host';
import { HostCatalogStore } from '#photos/host-worker/catalog-store';
import {
  type AffectedTreeFolders,
  recordAffectedFolders,
  toCatchUpPageResult,
} from '#photos/host-worker/change-page-adapter';
import { HostSyncClient, type HostSyncStatus } from '#photos/host-worker/sync-client';
import { HostViews } from '#photos/host-worker/views';
import { Catalog, prepareHostCatalog, STANDALONE_ROOT } from '@prism/catalog';
import { storeThumbnailBytes, thumbnailCache } from '@prism/media';
import { emptyFilter, type PhotoEntry, type ViewSpec } from '@prism/shared';
import { openSqlite } from '@prism/shared/sqlite';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';

async function tempDirectory(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'prism-host-readonly-'));
  onTestFinished(() => rm(dir, { force: true, recursive: true }));
  return dir;
}

function makeEntry(id: string): PhotoEntry {
  return {
    id,
    kind: 'image',
    metadata: { accessedMs: 1000, createdMs: 1000, inode: '55', modifiedMs: 2000, size: 2048 },
    name: id,
    parentId: '.',
  };
}

const ROOT_SPEC: ViewSpec = {
  descending: false,
  directoryId: '.',
  filter: emptyFilter(),
  recursive: true,
  search: '',
  show: 'all',
  sort: 'name',
  suggesting: false,
};

describe('host-worker version mismatch guidance and readOnlyNewer catalogs', () => {
  it('surfaces explicit Update Prism guidance on version mismatch without guessing or retrying', async () => {
    const dir = await tempDirectory();
    const host = await startLoopbackHost(dir);
    onTestFinished(() => host.close());

    host.control.capabilitiesOverride = { apiVersions: [2] };

    const catalogFile = path.join(dir, 'client.db');
    const catalogStore = new HostCatalogStore({
      catalogFile,
      connect: (files, root) => Catalog.inProcess(files, root, { views: true }),
    });
    const incompatible = Promise.withResolvers<HostSyncStatus>();
    const syncClient = new HostSyncClient({
      catalogStore,
      clientIdentity: host.clientIdentity,
      config: {
        addresses: { custom: null, local: '127.0.0.1', public: null },
        cacheDirectory: path.join(dir, 'thumbs'),
        catalogFile,
        displayName: 'Newer Host',
        editing: { kind: 'allowed' },
        fingerprint: host.hostIdentity.fingerprint,
        hostId: 'host-newer',
        identityFile: path.join(dir, 'unused.json'),
        libraryId: host.libraryId,
        libraryName: 'Photos',
        port: host.port,
        prismVersion: '0.20.3',
      },
      initialBackoffMs: 25,
      onCatalogUpdated: () => Promise.resolve(),
    });
    syncClient.onStatusChange((status) => {
      if (status.kind === 'incompatible') {
        incompatible.resolve(status);
      }
    });
    onTestFinished(async () => {
      await syncClient.close();
      await catalogStore.close();
    });

    syncClient.start();
    const status = await incompatible.promise;
    expect(status.kind).toBe('incompatible');
    if (status.kind === 'incompatible') {
      expect(status.reason).toMatch(/Update Prism\./u);
    }
    expect(syncClient.getClient()).toBeNull();
  });

  it('opens a catalog from a newer Prism build read-only and keeps browsing without overwriting it', async () => {
    const dir = await tempDirectory();
    const catalogFile = path.join(dir, 'newer-client.db');
    const prepared = prepareHostCatalog(catalogFile);
    if (prepared.kind !== 'ready') {
      throw new Error('Expected ready catalog.');
    }
    const seed = Catalog.inProcess(prepared.files, STANDALONE_ROOT);
    seed.write({ entries: [makeEntry('kept.jpg')], kind: 'list' });
    await seed.committed();
    await seed.close();

    // Inject an unknown future migration so `prepareHostCatalog` returns `readOnlyNewer`.
    const raw = openSqlite(catalogFile, { busyTimeoutMs: 5000, setUp: () => null });
    raw
      .prepare('INSERT INTO __drizzle_migrations (hash, created_at, name) VALUES (?, ?, ?)')
      .run('future-hash', Date.now(), '29991231235959_future_sync');
    raw.close();
    const beforeInode = (await stat(catalogFile)).ino;

    const catalogStore = new HostCatalogStore({
      catalogFile,
      connect: (files, root) => Catalog.inProcess(files, root, { views: true }),
    });
    const views = new HostViews(catalogStore);
    onTestFinished(async () => {
      views.closeAll();
      await catalogStore.close();
    });

    expect(catalogStore.isReadOnlyNewer).toBe(true);
    expect(catalogStore.updateRequiredMessage).toMatch(/Update Prism/u);

    const view = await views.open(ROOT_SPEC);
    expect(view.count).toBe(1);
    const rows = await views.rows(view.viewId, view.version, 0, 10);
    expect(rows?.map((row) => row.id)).toEqual(['kept.jpg']);
    expect((await stat(catalogFile)).ino).toBe(beforeInode);
  });

  it('formats host:port, ipv4:port, bare/bracketed IPv6, deduplicates case-insensitively, and tracks removed folders', async () => {
    expect(
      hostCandidateOrigins(
        {
          custom: 'home.example.com:9443',
          local: '2001:db8::1',
          public: '203.0.113.10:9443',
        },
        8443,
      ),
    ).toEqual([
      'https://[2001:db8::1]:8443',
      'https://home.example.com:9443',
      'https://203.0.113.10:9443',
    ]);

    expect(
      hostCandidateOrigins(
        {
          custom: '[2001:db8::1]:9443',
          local: '[2001:db8::1]',
          public: '2001:DB8::1',
        },
        8443,
      ),
    ).toEqual(['https://[2001:db8::1]:8443', 'https://[2001:db8::1]:9443']);

    expect(
      hostCandidateOrigins(
        { custom: 'Home.Example.Com:9443', local: 'home.example.com:9443', public: null },
        8443,
      ),
    ).toEqual(['https://home.example.com:9443']);

    expect(() => parseHostWorkerConfig({ hostId: '' })).toThrow();

    const affected: AffectedTreeFolders = {
      folders: new Set(),
      hasRemovedEntries: false,
      hasRemovedFolders: false,
      tiles: new Set(),
    };
    recordAffectedFolders(
      {
        catalogEpoch: 'epoch-1',
        entries: [],
        folderRatings: [],
        folders: [],
        formatVersion: 1,
        fromChangeNumber: 1,
        hasMore: false,
        latestChangeNumber: 2,
        removed: [
          { changeNumber: 2, removedMs: 1000, rowId: '42', table: 'folders' },
          { changeNumber: 2, removedMs: 1000, rowId: '43', table: 'entries' },
        ],
        requiresSnapshot: false,
        toChangeNumber: 2,
      },
      affected,
    );
    expect(affected.hasRemovedFolders).toBe(true);
    expect(affected.hasRemovedEntries).toBe(true);

    const adapted = toCatchUpPageResult(
      {
        catalogEpoch: 'epoch-2',
        entries: [],
        folderRatings: [],
        folders: [],
        formatVersion: 1,
        fromChangeNumber: 5,
        hasMore: false,
        latestChangeNumber: 9,
        removed: [],
        requiresSnapshot: true,
        toChangeNumber: 9,
      },
      'epoch-1',
    );
    expect(adapted).toMatchObject({ kind: 'requiresSnapshot', reason: 'epochChanged' });

    const dir = await tempDirectory();
    const cache = thumbnailCache(path.join(dir, 'thumbs'));
    await expect(storeThumbnailBytes(cache, '../../escape', Buffer.from('bad'))).rejects.toThrow(
      /Invalid thumbnail cache key/u,
    );
    await expect(storeThumbnailBytes(cache, 'not-hex', Buffer.from('bad'))).rejects.toThrow(
      /Invalid thumbnail cache key/u,
    );
  });
});
