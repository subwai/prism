import { startFakeHost } from '#hosts/__tests__/fake-host-server';
import {
  candidateOriginsOf,
  formatHostOrigin,
  HostConnectionPool,
  type LiveHostEndpoint,
} from '#hosts/connection-pool';
import { HostManager } from '#hosts/manager';
import { HostStore } from '#hosts/store';
import type { SavedHost } from '@prism/shared';
import { HOST_API_PATHS, HostStatusSchema, SyncTransportError } from '@prism/sync';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, onTestFinished, test } from 'vitest';

async function allocateClosedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
  return port;
}

function makeSavedHost(overrides: Partial<SavedHost> = {}): SavedHost {
  return {
    addresses: {
      custom: 'home.asuscomm.com',
      local: '192.168.1.20',
      public: '203.0.113.10',
    },
    displayName: 'Home NAS',
    fingerprint: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
    hostId: 'host-1',
    hostRole: null,
    lastConnectedMs: null,
    libraryId: null,
    libraryName: null,
    pairedAtMs: 1_700_000_000_000,
    port: 8443,
    role: 'owner',
    ...overrides,
  };
}

describe('Remote host origin formatting, priority fallback, IPv6, and learned public IP', () => {
  test('formats IPv4, IPv6 literals, hostnames, and explicit ports into valid HTTPS origins', () => {
    expect(formatHostOrigin('192.168.1.20', 8443)).toBe('https://192.168.1.20:8443');
    expect(formatHostOrigin('203.0.113.10:9443', 8443)).toBe('https://203.0.113.10:9443');
    expect(formatHostOrigin('home.asuscomm.com', 8443)).toBe('https://home.asuscomm.com:8443');
    expect(formatHostOrigin('home.asuscomm.com:9443', 8443)).toBe('https://home.asuscomm.com:9443');
    expect(formatHostOrigin('2001:db8::1', 8443)).toBe('https://[2001:db8::1]:8443');
    expect(formatHostOrigin('[2001:db8::1]', 8443)).toBe('https://[2001:db8::1]:8443');
    expect(formatHostOrigin('[2001:db8::1]:9443', 8443)).toBe('https://[2001:db8::1]:9443');
  });

  test('orders candidates as live mDNS -> saved local -> custom hostname -> learned public IP and deduplicates', () => {
    const host = makeSavedHost({
      addresses: {
        custom: 'home.asuscomm.com:9443',
        local: '192.168.1.20',
        public: '2001:db8::42',
      },
      port: 8443,
    });

    expect(candidateOriginsOf(host, { address: '192.168.1.99', port: 8444 })).toEqual([
      'https://192.168.1.99:8444',
      'https://192.168.1.20:8443',
      'https://home.asuscomm.com:9443',
      'https://[2001:db8::42]:8443',
    ]);

    // Live mDNS matching saved local is deduplicated cleanly.
    expect(candidateOriginsOf(host, { address: '192.168.1.20', port: 8443 })).toEqual([
      'https://192.168.1.20:8443',
      'https://home.asuscomm.com:9443',
      'https://[2001:db8::42]:8443',
    ]);
  });

  test('falls back from dead local address to live mDNS, custom hostname, and IPv6 public address while enforcing pinned keys', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'prism-host-fallback-'));
    onTestFinished(() => rm(dir, { force: true, recursive: true }));

    const store = new HostStore(dir);
    const clientIdentity = await store.getOrCreateIdentity();

    // Real host listening on IPv6 loopback (::1) to verify bracketed IPv6 HTTPS connections.
    const realHost = await startFakeHost({ host: '::1', publicAddress: '2001:db8::10' });
    realHost.authorizedFingerprints.add(clientIdentity.fingerprint);

    // Impostor host with a different key simulating a hijacked custom hostname.
    const impostorHost = await startFakeHost({ hostId: 'impostor-host' });
    const deadPort = await allocateClosedPort();

    let liveEndpoint: LiveHostEndpoint | null = null;
    const pool = new HostConnectionPool(store, {
      connectTimeoutMs: 2000,
      resolveLiveAddress: () => liveEndpoint,
    });
    onTestFinished(() => pool.closeAll());

    await store.upsertSavedHost(
      makeSavedHost({
        addresses: {
          custom: `127.0.0.1:${impostorHost.port}`,
          local: `127.0.0.1:${deadPort}`,
          public: `[::1]:${realHost.port}`,
        },
        fingerprint: realHost.identity.fingerprint,
        hostId: 'host-test-1',
        port: deadPort,
      }),
    );

    // Local is dead, custom points to an impostor (pin-mismatch), public is real IPv6 host ->
    // impostor is rejected and connection succeeds against the pinned real host over IPv6!
    const status = await pool.withClient('host-test-1', (client) =>
      client.requestJson({
        method: 'GET',
        path: HOST_API_PATHS.status,
        schema: HostStatusSchema,
      }),
    );
    expect(status.body.hostId).toBe('host-test-1');
    expect(status.body.publicAddress).toBe('2001:db8::10');

    // Now remove the valid public address so only dead local + impostor custom remain ->
    // must fail with `pin-mismatch` (a hijacked hostname can never impersonate the host).
    await pool.closeHost('host-test-1');
    await store.updateHostAddresses('host-test-1', { public: null });
    let caught: unknown;
    try {
      await pool.getClient('host-test-1');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(SyncTransportError);
    expect((caught as SyncTransportError).code).toBe('pin-mismatch');

    // When live mDNS discovers the real host on the LAN, live mDNS wins ahead of dead local & impostor custom.
    liveEndpoint = { address: '::1', port: realHost.port };
    const lanClient = await pool.getClient('host-test-1');
    expect(lanClient.peerFingerprint).toBe(realHost.identity.fingerprint);
  });

  test('persists learned IPv6 and host:port public addresses from getStatus in HostStore', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'prism-host-public-ip-'));
    onTestFinished(() => rm(dir, { force: true, recursive: true }));

    const fakeHost = await startFakeHost({ publicAddress: '2001:db8::cafe' });
    const manager = new HostManager({
      connectTimeoutMs: 3000,
      dataDirectory: dir,
      prismVersion: '0.20.3',
      requestTimeoutMs: 3000,
    });
    onTestFinished(() => manager.close());

    const paired = await manager.pair({
      address: '127.0.0.1',
      code: fakeHost.pairingWindow?.formattedCode ?? '',
      customAddress: 'Home.AsusComm.com:9443',
      port: fakeHost.port,
    });
    expect(paired.kind).toBe('paired');

    const status = await manager.getStatus('host-test-1');
    expect(status).toMatchObject({ kind: 'online', status: { publicAddress: '2001:db8::cafe' } });

    const saved = await manager.store.getSavedHost('host-test-1');
    expect(saved?.addresses.public).toBe('2001:db8::cafe');

    // Updating custom hostname through manager persists and clears cleanly.
    const updated = await manager.updateAddresses({
      customAddress: 'photos.example.com',
      hostId: 'host-test-1',
    });
    expect(updated.addresses.custom).toBe('photos.example.com');
    expect(updated.port).toBe(fakeHost.port);

    const cleared = await manager.updateAddresses({
      customAddress: null,
      hostId: 'host-test-1',
    });
    expect(cleared.addresses.custom).toBeNull();
  });
});
