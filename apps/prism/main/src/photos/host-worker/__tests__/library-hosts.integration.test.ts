import { startLoopbackHost } from '#photos/host-worker/__tests__/loopback-host';
import {
  makeLoopbackConfig,
  makeTestEntry,
  testTempDirectory,
} from '#photos/host-worker/__tests__/loopback-wire';
import { LibraryHosts } from '#photos/host-worker/library-hosts';
import type { HostSyncStatus } from '#photos/host-worker/sync-connection';
import type { NumberedCatalogEntry } from '@prism/catalog';
import { Listeners, type PhotoEntry } from '@prism/shared';
import type { SyncTransportClient } from '@prism/sync';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';

const OWN_HOST = 'host-1';
const MIRROR = 'mirror-1';

/** `entry` as the catalog copied from the library's own host lists it, under that host's number. */
function numbered({ id, metadata }: PhotoEntry, entry: number) {
  const { inode, modifiedMs, size } = metadata ?? {};
  return { entry, id, inode, modifiedMs, size } as NumberedCatalogEntry;
}

/** A library whose own host the test connects and disconnects, and a mirror that has `entries`. */
async function libraryWithMirror(entries: PhotoEntry[]) {
  const folder = await testTempDirectory('prism-library-hosts-');
  await mkdir(path.join(folder, 'mirror'));
  const mirror = await startLoopbackHost(path.join(folder, 'mirror'));
  mirror.catalog.write({ entries, kind: 'list' });
  await mirror.catalog.committed();

  const statuses = new Listeners<HostSyncStatus>();
  const ownClient = {} as SyncTransportClient;
  const own: { client: SyncTransportClient | null } = { client: ownClient };
  const unused = path.join(folder, 'unused');
  const hosts = new LibraryHosts({
    clientIdentity: mirror.clientIdentity,
    config: {
      ...makeLoopbackConfig({
        cacheDirectory: unused,
        catalogFile: unused,
        fingerprint: 'sha256:own',
        identityFile: unused,
        libraryId: mirror.libraryId,
        port: 1,
      }),
      otherHosts: [
        {
          addresses: { custom: null, local: '127.0.0.1', public: null },
          displayName: 'Attic Mirror',
          fingerprint: mirror.hostIdentity.fingerprint,
          hostId: MIRROR,
          port: mirror.port,
        },
      ],
    },
    syncClient: {
      getClient: () => own.client,
      onStatusChange: (listener) => statuses.add(listener),
    },
  });
  onTestFinished(async () => {
    hosts.close();
    await mirror.close();
  });
  return {
    comeBack: () => {
      own.client = ownClient;
      statuses.tell({ kind: 'online' });
    },
    goOffline: () => {
      own.client = null;
      statuses.tell({ kind: 'offline', reason: 'gone' });
    },
    hosts,
    mirror,
  };
}

test('reads from a mirror, by its own numbers, only while the library’s host is offline', async () => {
  const beach = makeTestEntry('Trips/beach.jpg', 'image', '9');
  const { comeBack, goOffline, hosts, mirror } = await libraryWithMirror([
    makeTestEntry('Trips', 'directory', '8'),
    beach,
  ]);
  const entry = numbered(beach, 700);
  expect(hosts.current()?.hostId).toBe(OWN_HOST);
  expect(await hosts.locate(entry)).toEqual({
    entry: 700,
    hostId: OWN_HOST,
    needsConversion: false,
  });

  goOffline();
  await vi.waitFor(() => expect(hosts.otherHostName()).toBe('Attic Mirror'), { interval: 5 });
  const mirrorsNumber = await mirror.catalog.call('entryNumber', beach.id);
  expect(mirrorsNumber).not.toBe(700);
  expect(await hosts.locate(entry)).toEqual({
    entry: mirrorsNumber,
    hostId: MIRROR,
    needsConversion: false,
  });

  comeBack();
  expect(hosts.current()?.hostId).toBe(OWN_HOST);
  expect(hosts.otherHostName()).toBeNull();
});

test('takes a file from a mirror only in the version the catalog lists', async () => {
  const beach = makeTestEntry('Trips/beach.jpg', 'image', '9');
  const { goOffline, hosts } = await libraryWithMirror([
    makeTestEntry('Trips', 'directory', '8'),
    beach,
  ]);
  goOffline();
  await vi.waitFor(() => expect(hosts.otherHostName()).not.toBeNull(), { interval: 5 });
  const host = hosts.current();

  const listed = numbered(beach, 700);
  const roundedByDisk = { ...listed, modifiedMs: (listed.modifiedMs ?? 0) + 0.7 };
  const changedSince = { ...listed, modifiedMs: (listed.modifiedMs ?? 0) + 60_000 };
  const notCopied = { ...listed, id: 'Trips/new.jpg' };
  expect((await host?.numbersOf([roundedByDisk]))?.size).toBe(1);
  expect((await host?.numbersOf([changedSince, notCopied]))?.size).toBe(0);
  // It has nowhere else to come from, so opening it says the library's own host is offline.
  expect(await hosts.locate(changedSince)).toEqual({
    entry: 700,
    hostId: OWN_HOST,
    needsConversion: false,
  });
});
