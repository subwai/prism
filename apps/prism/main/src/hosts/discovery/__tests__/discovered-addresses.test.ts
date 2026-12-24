import { HostManager } from '#hosts/manager';
import type { SavedHost } from '@prism/shared';
import { encodeDnsResponse, MdnsHostBrowser, PRISM_MDNS_SERVICE_TYPE } from '@prism/sync';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

/** The packet by which the host `host-nas` says where it is on the local network. */
function announcementOfNas({ address, port }: { address: string; port: number }): Buffer {
  const name = `home-nas.${PRISM_MDNS_SERVICE_TYPE}`;
  const target = 'home-nas.local';
  return encodeDnsResponse([
    { kind: 'srv', name, port, target, ttl: 120 },
    { entries: { id: 'host-nas', name: 'Home NAS' }, kind: 'txt', name, ttl: 120 },
    { address, kind: 'a', name: target, ttl: 120 },
  ]);
}

test('HostManager annotates paired status and refreshes local address from mDNS', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'prism-host-mdns-'));
  onTestFinished(() => rm(dir, { force: true, recursive: true }));

  const browser = new MdnsHostBrowser({ now: () => 50_000 });
  const manager = new HostManager({
    dataDirectory: dir,
    mdnsBrowser: browser,
    prismVersion: '0.20.2',
  });
  onTestFinished(() => manager.close());

  const savedHost: SavedHost = {
    addresses: { custom: null, local: '192.168.1.10', public: null },
    displayName: 'Home NAS',
    fingerprint: 'sha256:2222222222222222222222222222222222222222222222222222222222222222',
    hostId: 'host-nas',
    hostRole: null,
    lastConnectedMs: 40_000,
    libraryId: 'lib-1',
    libraryName: 'Photos',
    pairedAtMs: 40_000,
    port: 8443,
    role: 'owner',
  };
  await manager.store.upsertSavedHost(savedHost);

  browser.handlePacket(announcementOfNas({ address: '192.168.1.77', port: 8444 }));

  const discovered = await manager.discoveredHosts();
  expect(discovered).toHaveLength(1);
  expect(discovered[0]?.paired).toBe(true);

  await manager.flush();
  const updated = await manager.store.getSavedHost('host-nas');
  expect(updated?.addresses.local).toBe('192.168.1.77');
  expect(updated?.port).toBe(8444);
});
