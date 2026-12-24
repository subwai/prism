import {
  decodeDnsPacket,
  type DnsRecord,
  encodeDnsResponse,
  encodePtrQuery,
  PRISM_MDNS_SERVICE_TYPE,
} from '#hosts/discovery/dns-sd-codec';
import { MdnsHostBrowser } from '#hosts/discovery/mdns-browser';
import { HostManager } from '#hosts/manager';
import type { DiscoveredHost, SavedHost } from '@prism/shared';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, onTestFinished, test } from 'vitest';

function hostAnnouncementPacket(options: {
  address?: string;
  apiVersion?: string;
  displayName: string;
  hostId: string;
  instanceName: string;
  port: number;
  targetHost: string;
  ttl?: number;
}): Buffer {
  const ttl = options.ttl ?? 120;
  const serviceName = `${options.instanceName}.${PRISM_MDNS_SERVICE_TYPE}`;
  const records: DnsRecord[] = [
    { kind: 'ptr', name: PRISM_MDNS_SERVICE_TYPE, target: serviceName, ttl },
    { kind: 'srv', name: serviceName, port: options.port, target: options.targetHost, ttl },
    {
      entries: Object.fromEntries([
        ['id', options.hostId],
        ['name', options.displayName],
        ['v', options.apiVersion ?? '1'],
      ]),
      kind: 'txt',
      name: serviceName,
      ttl,
    },
  ];
  if (options.address) {
    records.push({ address: options.address, kind: 'a', name: options.targetHost, ttl });
  }
  return encodeDnsResponse(records);
}

describe('dns-sd-codec', () => {
  test('encodes PTR queries for _prism._tcp.local and round-trips DNS-SD response records', () => {
    expect(PRISM_MDNS_SERVICE_TYPE).toBe('_prism._tcp.local');
    const query = encodePtrQuery();
    const decodedQuery = decodeDnsPacket(query);
    expect(decodedQuery).toEqual({ isResponse: false, records: [] });

    const packet = hostAnnouncementPacket({
      address: '192.168.1.50',
      displayName: 'Living Room NAS',
      hostId: 'host-abc',
      instanceName: 'living-room',
      port: 8443,
      targetHost: 'nas.local',
    });
    const decoded = decodeDnsPacket(packet);
    expect(decoded?.isResponse).toBe(true);
    expect(decoded?.records).toHaveLength(4);
    expect(decoded?.records[1]).toEqual({
      kind: 'srv',
      name: `living-room.${PRISM_MDNS_SERVICE_TYPE}`,
      port: 8443,
      target: 'nas.local',
      ttl: 120,
    });
  });

  test('returns null for truncated or looping compression pointer packets', () => {
    expect(decodeDnsPacket(Buffer.from([0, 1, 2]))).toBeNull();

    // Header claiming 1 answer with a self-referential compression pointer at byte 12.
    const cyclic = Buffer.alloc(16);
    cyclic.writeUInt16BE(0x84_00, 2);
    cyclic.writeUInt16BE(1, 6);
    cyclic[12] = 0xc0;
    cyclic[13] = 12;
    expect(decodeDnsPacket(cyclic)).toBeNull();
  });
});

describe('MdnsHostBrowser', () => {
  test('prefers the A record matching the UDP sender address when a host advertises multiple IPs', () => {
    const browser = new MdnsHostBrowser({ now: () => 20_000 });
    const serviceName = `desktop.${PRISM_MDNS_SERVICE_TYPE}`;
    const baseRecords: DnsRecord[] = [
      { kind: 'ptr', name: PRISM_MDNS_SERVICE_TYPE, target: serviceName, ttl: 120 },
      { kind: 'srv', name: serviceName, port: 8443, target: 'desktop.local', ttl: 120 },
      {
        entries: Object.fromEntries([
          ['id', 'host-win'],
          ['name', 'Desktop'],
          ['v', '1'],
        ]),
        kind: 'txt',
        name: serviceName,
        ttl: 120,
      },
    ];

    // Virtual WSL/Hyper-V IP listed after the real LAN IP.
    browser.handlePacket(
      encodeDnsResponse([
        ...baseRecords,
        { address: '192.168.1.100', kind: 'a', name: 'desktop.local', ttl: 120 },
        { address: '172.26.48.1', kind: 'a', name: 'desktop.local', ttl: 120 },
      ]),
      '192.168.1.100',
    );
    expect(browser.list()[0]?.address).toBe('192.168.1.100');

    // Virtual IP listed before the real LAN IP.
    browser.handlePacket(
      encodeDnsResponse([
        ...baseRecords,
        { address: '172.26.48.1', kind: 'a', name: 'desktop.local', ttl: 120 },
        { address: '192.168.1.100', kind: 'a', name: 'desktop.local', ttl: 120 },
      ]),
      '192.168.1.100',
    );
    expect(browser.list()[0]?.address).toBe('192.168.1.100');
  });

  test('discovers hosts, removes them on goodbye (TTL 0), and expires stale entries', () => {
    let nowMs = 10_000;
    const browser = new MdnsHostBrowser({ now: () => nowMs });
    const emissions: DiscoveredHost[][] = [];
    browser.onChange((hosts) => emissions.push(hosts));

    browser.handlePacket(
      hostAnnouncementPacket({
        address: '192.168.1.42',
        displayName: 'Studio Mac',
        hostId: 'host-studio',
        instanceName: 'studio',
        port: 9443,
        targetHost: 'studio.local',
        ttl: 30,
      }),
    );

    expect(browser.list()).toEqual([
      {
        address: '192.168.1.42',
        apiVersion: 1,
        displayName: 'Studio Mac',
        hostId: 'host-studio',
        lastSeenMs: 10_000,
        paired: false,
        port: 9443,
      },
    ]);
    expect(emissions).toHaveLength(1);

    // Advance past TTL and prune.
    nowMs += 31_000;
    browser.pruneExpired();
    expect(browser.list()).toEqual([]);
    expect(emissions).toHaveLength(2);

    // Re-announce without an A record (falls back to UDP sender address), then send goodbye.
    browser.handlePacket(
      hostAnnouncementPacket({
        displayName: 'Studio Mac',
        hostId: 'host-studio',
        instanceName: 'studio',
        port: 9443,
        targetHost: 'studio.local',
      }),
      '192.168.1.99',
    );
    expect(browser.list()[0]?.address).toBe('192.168.1.99');

    browser.handlePacket(
      hostAnnouncementPacket({
        displayName: 'Studio Mac',
        hostId: 'host-studio',
        instanceName: 'studio',
        port: 9443,
        targetHost: 'studio.local',
        ttl: 0,
      }),
    );
    expect(browser.list()).toEqual([]);
  });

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

    browser.handlePacket(
      hostAnnouncementPacket({
        address: '192.168.1.77',
        displayName: 'Home NAS',
        hostId: 'host-nas',
        instanceName: 'home-nas',
        port: 8444,
        targetHost: 'home-nas.local',
      }),
    );

    const discovered = await manager.discoveredHosts();
    expect(discovered).toHaveLength(1);
    expect(discovered[0]?.paired).toBe(true);

    await manager.flush();
    const updated = await manager.store.getSavedHost('host-nas');
    expect(updated?.addresses.local).toBe('192.168.1.77');
    expect(updated?.port).toBe(8444);
  });
});
