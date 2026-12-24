import { loadOrCreateHostIdentity } from '#auth/identity';
import { openHostDatabase } from '#database/open';
import { type HostFinder, tellOldPrimary } from '#mirror/take-over/tell-old-primary';
import {
  deleteMirrorSource,
  findMirrorSource,
  type MirrorSource,
  saveMirrorSource,
} from '#repositories/mirror-source';
import type { DiscoveredHost } from '@prism/shared';
import { OPERATION_API_PATHS, type SyncTransportClient } from '@prism/sync';
import { expect, onTestFinished, test, vi } from 'vitest';

/** Where the old primary was when it was copied from. Nothing answers there. */
const OLD_ORIGIN = 'https://127.0.0.1:1';
const OLD_PRIMARY_KEY = `sha256:${'a'.repeat(64)}`;
const IMPOSTOR_KEY = `sha256:${'f'.repeat(64)}`;
const NEW_PORT = 9443;
const NEW_ORIGIN = `https://127.0.0.1:${NEW_PORT}`;

/** Fake transport that only connects when origin matches and the peer proves the pinned host key. */
function makeFakeTransport(peer: { key: string; origin: string }) {
  const heard = vi.fn<(path: string) => void>();
  const connectPrimary = (source: MirrorSource): Promise<SyncTransportClient> => {
    if (source.origin !== peer.origin || source.hostKey !== peer.key) {
      return Promise.reject(new Error('Unreachable or key mismatch.'));
    }
    const client = {
      close: () => Promise.resolve(),
      peerFingerprint: peer.key,
      requestJson: (options: { path: string }) => {
        heard(options.path);
        return Promise.resolve({ body: { hostRole: 'read-only' }, headers: {}, status: 200 });
      },
    } as unknown as SyncTransportClient;
    return Promise.resolve(client);
  };
  return { connectPrimary, heard };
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
  const { connectPrimary, heard } = makeFakeTransport({ key: OLD_PRIMARY_KEY, origin: NEW_ORIGIN });
  const { db, host } = makePromotedMirror(OLD_PRIMARY_KEY);
  const hostFinder = findsHost(OLD_PRIMARY_KEY, NEW_PORT);

  const telling = tellOldPrimary({ connectPrimary, db, host, hostFinder });
  onTestFinished(() => telling?.close());
  await vi.waitFor(() => expect(findMirrorSource(db)).toBeNull(), { interval: 1 });
  expect(heard.mock.calls).toEqual([[OPERATION_API_PATHS.primaryRecords]]);
  expect(hostFinder.start).toHaveBeenCalledOnce();
  expect(hostFinder.stop).toHaveBeenCalledOnce();
});

test('sends nothing to a host that only announces the old primary’s key', async () => {
  const { connectPrimary, heard } = makeFakeTransport({ key: IMPOSTOR_KEY, origin: NEW_ORIGIN });
  const { db, host } = makePromotedMirror(OLD_PRIMARY_KEY);

  const telling = tellOldPrimary({
    connectPrimary,
    db,
    host,
    hostFinder: findsHost(OLD_PRIMARY_KEY, NEW_PORT),
  });
  // Waits for the first try to end.
  await telling?.close();
  expect(heard).not.toHaveBeenCalled();
  expect(findMirrorSource(db)).toEqual({ hostKey: OLD_PRIMARY_KEY, origin: OLD_ORIGIN });
});

test('leaves alone the new source of a host that is made a mirror during a try', async () => {
  const { connectPrimary, heard } = makeFakeTransport({ key: OLD_PRIMARY_KEY, origin: NEW_ORIGIN });
  const { db, host } = makePromotedMirror(OLD_PRIMARY_KEY);
  const newSource = { hostKey: `sha256:${'c'.repeat(64)}`, origin: 'https://127.0.0.1:2' };
  const hostFinder = findsHost(OLD_PRIMARY_KEY, NEW_PORT);
  const { list } = hostFinder;
  hostFinder.list = () => {
    saveMirrorSource(db, newSource);
    return list();
  };

  const telling = tellOldPrimary({ connectPrimary, db, host, hostFinder });
  onTestFinished(() => telling?.close());
  await vi.waitFor(() => expect(hostFinder.stop).toHaveBeenCalled(), { interval: 1 });
  expect(heard).toHaveBeenCalledOnce();
  expect(findMirrorSource(db)).toEqual(newSource);
});

test('looks for no host when there is no old primary to tell', () => {
  const { db, host } = makePromotedMirror('sha256:unused');
  deleteMirrorSource(db);
  const hostFinder = findsHost('sha256:unused', 1);
  expect(tellOldPrimary({ db, host, hostFinder })).toBeNull();
  expect(hostFinder.start).not.toHaveBeenCalled();
});
