import { loadOrCreateHostIdentity } from '#auth/identity';
import { openHostDatabase } from '#database/open';
import { type HostFinder, tellOldPrimary } from '#mirror/take-over/tell-old-primary';
import {
  deleteMirrorSource,
  findMirrorSource,
  saveMirrorSource,
} from '#repositories/mirror-source';
import type { DiscoveredHost } from '@prism/shared';
import { generateDeviceIdentity, Http2SyncServer, OPERATION_API_PATHS } from '@prism/sync';
import { expect, onTestFinished, test, vi } from 'vitest';

/** Where the old primary was when it was copied from. Nothing answers there. */
const OLD_ORIGIN = 'https://127.0.0.1:1';

/** A host on this machine that stops being a primary once it is sent records, and counts those. */
async function startReplacedPrimary() {
  const identity = generateDeviceIdentity({ commonName: 'Old primary' });
  const heard = vi.fn<(path: string) => void>();
  const server = await Http2SyncServer.listen({
    authorize: () => true,
    handler: (request, response) => {
      heard(request.path);
      response.sendJson(200, { hostRole: 'read-only' });
    },
    host: '127.0.0.1',
    identity,
    port: 0,
  });
  onTestFinished(() => server.close());
  return { heard, key: identity.fingerprint, port: server.address.port };
}

/** A promoted mirror that still has to tell the primary with `oldPrimaryKey`. */
function makePromotedMirror(oldPrimaryKey: string) {
  const db = openHostDatabase(':memory:');
  onTestFinished(() => db.$client.close());
  saveMirrorSource(db, { hostKey: oldPrimaryKey, origin: OLD_ORIGIN });
  return { db, host: loadOrCreateHostIdentity(db) };
}

/** Finds one host, which announces that it has the key `fingerprint` and answers at `port`. */
function findsHost(fingerprint: string, port: number) {
  const announced: DiscoveredHost = {
    address: '127.0.0.1',
    apiVersion: 1,
    displayName: 'Old primary',
    fingerprint,
    hostId: 'old-primary',
    lastSeenMs: 0,
    paired: false,
    port,
  };
  return {
    list: () => [announced],
    start: vi.fn<HostFinder['start']>(),
    stop: vi.fn<HostFinder['stop']>(),
  };
}

test('tells the old primary at the address it now announces, and then stops looking', async () => {
  const oldPrimary = await startReplacedPrimary();
  const { db, host } = makePromotedMirror(oldPrimary.key);
  const hostFinder = findsHost(oldPrimary.key, oldPrimary.port);

  const telling = tellOldPrimary({ db, host, hostFinder });
  onTestFinished(() => telling?.close());
  await vi.waitFor(() => expect(findMirrorSource(db)).toBeNull(), { interval: 5 });
  expect(oldPrimary.heard.mock.calls).toEqual([[OPERATION_API_PATHS.primaryRecords]]);
  expect(hostFinder.start).toHaveBeenCalledOnce();
  expect(hostFinder.stop).toHaveBeenCalledOnce();
});

test('sends nothing to a host that only announces the old primary’s key', async () => {
  const impostor = await startReplacedPrimary();
  const oldPrimaryKey = `sha256:${'a'.repeat(64)}`;
  const { db, host } = makePromotedMirror(oldPrimaryKey);

  const telling = tellOldPrimary({
    db,
    host,
    hostFinder: findsHost(oldPrimaryKey, impostor.port),
  });
  // Waits for the first try to end.
  await telling?.close();
  expect(impostor.heard).not.toHaveBeenCalled();
  expect(findMirrorSource(db)).toEqual({ hostKey: oldPrimaryKey, origin: OLD_ORIGIN });
});

test('leaves alone the new source of a host that is made a mirror during a try', async () => {
  const oldPrimary = await startReplacedPrimary();
  const { db, host } = makePromotedMirror(oldPrimary.key);
  const newSource = { hostKey: `sha256:${'c'.repeat(64)}`, origin: 'https://127.0.0.1:2' };
  const hostFinder = findsHost(oldPrimary.key, oldPrimary.port);
  const { list } = hostFinder;
  hostFinder.list = () => {
    saveMirrorSource(db, newSource);
    return list();
  };

  const telling = tellOldPrimary({ db, host, hostFinder });
  onTestFinished(() => telling?.close());
  await vi.waitFor(() => expect(hostFinder.stop).toHaveBeenCalled(), { interval: 5 });
  expect(oldPrimary.heard).toHaveBeenCalledOnce();
  expect(findMirrorSource(db)).toEqual(newSource);
});

test('looks for no host when there is no old primary to tell', () => {
  const { db, host } = makePromotedMirror('sha256:unused');
  deleteMirrorSource(db);
  const hostFinder = findsHost('sha256:unused', 1);
  expect(tellOldPrimary({ db, host, hostFinder })).toBeNull();
  expect(hostFinder.start).not.toHaveBeenCalled();
});
