import { hostReadOnlyReason } from '#photos/host-config';
import { startLoopbackHost } from '#photos/host-worker/__tests__/loopback-host';
import { makeLoopbackConfig, testTempDirectory } from '#photos/host-worker/__tests__/loopback-wire';
import { HostCatalogStore } from '#photos/host-worker/catalog-store';
import { HostSyncClient } from '#photos/host-worker/sync-client';
import { Catalog } from '@prism/catalog';
import type { HostRole } from '@prism/sync';
import path from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';

test('only an owner’s or a member’s computer edits, and only while its host is the primary', () => {
  expect(hostReadOnlyReason({ deviceRole: 'owner', hostRole: 'primary' })).toBeNull();
  expect(hostReadOnlyReason({ deviceRole: 'member', hostRole: 'primary' })).toBeNull();
  expect(hostReadOnlyReason({ deviceRole: 'viewer', hostRole: 'primary' })).toMatch(/only view/u);
  expect(hostReadOnlyReason({ deviceRole: 'owner', hostRole: 'mirror' })).toMatch(/primary host/u);
  expect(hostReadOnlyReason({ deviceRole: 'owner', hostRole: null })).toMatch(/primary host/u);
});

test('an open library hears when its host stops being the primary, and when it is again', async () => {
  const folder = await testTempDirectory('prism-host-role-');
  const host = await startLoopbackHost(folder);
  host.control.capabilitiesOverride = { hostRole: 'primary' };
  const catalogFile = path.join(folder, 'client.db');
  const catalogStore = new HostCatalogStore({
    catalogFile,
    connect: (files, root) => Catalog.inProcess(files, root, { views: true }),
  });
  // The first sync starts once the host's events are heard.
  const synced = Promise.withResolvers<null>();
  const syncClient = new HostSyncClient({
    catalogStore,
    clientIdentity: host.clientIdentity,
    config: makeLoopbackConfig({
      cacheDirectory: path.join(folder, 'thumbs'),
      catalogFile,
      fingerprint: host.hostIdentity.fingerprint,
      identityFile: path.join(folder, 'unused.json'),
      libraryId: host.libraryId,
      port: host.port,
    }),
    onCatalogUpdated: () => synced.resolve(null),
  });
  onTestFinished(async () => {
    await syncClient.close();
    await catalogStore.close();
    await host.close();
  });
  const rolesHeard: HostRole[] = [];
  syncClient.onOnline(({ hostRole }) => rolesHeard.push(hostRole));
  syncClient.start();
  await synced.promise;

  // A host opens its library again for a new role, and then sends the library's status.
  const openLibraryAs = async (hostRole: HostRole) => {
    host.control.capabilitiesOverride = { hostRole };
    await host.pushEvent({ kind: 'library-status', libraryId: host.libraryId, online: true });
  };
  await openLibraryAs('read-only');
  await vi.waitFor(() => expect(rolesHeard).toEqual(['primary', 'read-only']), { interval: 5 });
  // The same role again is no news.
  await openLibraryAs('read-only');
  await openLibraryAs('primary');
  await vi.waitFor(() => expect(rolesHeard).toEqual(['primary', 'read-only', 'primary']), {
    interval: 5,
  });
});
