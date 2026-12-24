import { hostReadOnlyReason } from '#photos/host-config';
import { startLoopbackHost } from '#photos/host-worker/__tests__/loopback-host';
import { makeLoopbackConfig, testTempDirectory } from '#photos/host-worker/__tests__/loopback-wire';
import { HostCatalogStore } from '#photos/host-worker/catalog-store';
import { HostSyncClient } from '#photos/host-worker/sync-client';
import { Catalog } from '@prism/catalog';
import type { EditingRoles } from '@prism/sync';
import path from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';

test('only an owner’s or a member’s computer edits, and only while its host is the primary', () => {
  expect(hostReadOnlyReason({ deviceRole: 'owner', hostRole: 'primary' })).toBeNull();
  expect(hostReadOnlyReason({ deviceRole: 'member', hostRole: 'primary' })).toBeNull();
  expect(hostReadOnlyReason({ deviceRole: 'viewer', hostRole: 'primary' })).toMatch(/only view/u);
  expect(hostReadOnlyReason({ deviceRole: 'owner', hostRole: 'mirror' })).toMatch(/primary host/u);
  expect(hostReadOnlyReason({ deviceRole: 'owner', hostRole: null })).toMatch(/primary host/u);
});

/** Opens the library of a host with `roles`, and collects the roles the open library hears. */
async function openLibraryWithRoles(roles: EditingRoles) {
  const folder = await testTempDirectory('prism-host-role-');
  const host = await startLoopbackHost(folder);
  host.control.capabilitiesOverride = roles;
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
  const rolesHeard: EditingRoles[] = [];
  syncClient.onOnline(({ deviceRole, hostRole }) => rolesHeard.push({ deviceRole, hostRole }));
  syncClient.start();
  await synced.promise;
  return {
    /** Gives the host or this Mac another role, and sends the library's status, as a host does. */
    changeRoles: async (next: EditingRoles) => {
      host.control.capabilitiesOverride = next;
      await host.pushEvent({ kind: 'library-status', libraryId: host.libraryId, online: true });
    },
    expectHeard: (expected: EditingRoles[]) =>
      vi.waitFor(() => expect(rolesHeard).toEqual(expected), { interval: 5 }),
  };
}

test('an open library hears when its host stops being the primary, and when it is again', async () => {
  // An older host, which doesn't say this Mac's role.
  const library = await openLibraryWithRoles({ hostRole: 'primary' });
  await library.changeRoles({ hostRole: 'read-only' });
  await library.expectHeard([{ hostRole: 'primary' }, { hostRole: 'read-only' }]);
  // The same role again is no news.
  await library.changeRoles({ hostRole: 'read-only' });
  await library.changeRoles({ hostRole: 'primary' });
  await library.expectHeard([
    { hostRole: 'primary' },
    { hostRole: 'read-only' },
    { hostRole: 'primary' },
  ]);
});

test('an open library hears when an owner changes this Mac’s role', async () => {
  const viewer: EditingRoles = { deviceRole: 'viewer', hostRole: 'primary' };
  const member: EditingRoles = { deviceRole: 'member', hostRole: 'primary' };
  const library = await openLibraryWithRoles(viewer);
  await library.changeRoles(member);
  await library.expectHeard([viewer, member]);
  await library.changeRoles(viewer);
  await library.expectHeard([viewer, member, viewer]);
});
