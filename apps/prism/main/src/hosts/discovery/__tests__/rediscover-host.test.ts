import { HostManager } from '#hosts/manager';
import type { SavedHost } from '@prism/shared';
import {
  encodeDnsResponse,
  type Http2SyncClient,
  MdnsHostBrowser,
  PRISM_MDNS_SERVICE_TYPE,
  SyncTransportError,
} from '@prism/sync';
import type { Socket } from 'node:dgram';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, onTestFinished, test, vi } from 'vitest';

const TEST_FINGERPRINT = 'sha256:2222222222222222222222222222222222222222222222222222222222222222';

interface FakePooledClient {
  origin: string;
}

function fakeClientFor(origin: string): Http2SyncClient & FakePooledClient {
  return {
    close: vi.fn(() => Promise.resolve()),
    origin,
    peerFingerprint: TEST_FINGERPRINT,
  } as unknown as Http2SyncClient & FakePooledClient;
}

function announcementOfNas({ address, port }: { address: string; port: number }): Buffer {
  const name = `home-nas.${PRISM_MDNS_SERVICE_TYPE}`;
  const target = 'home-nas.local';
  return encodeDnsResponse([
    { kind: 'srv', name, port, target, ttl: 120 },
    { entries: { id: 'host-nas', name: 'Home NAS' }, kind: 'txt', name, ttl: 120 },
    { address, kind: 'a', name: target, ttl: 120 },
  ]);
}

function makeSavedNas(overrides: Partial<SavedHost> = {}): SavedHost {
  return {
    addresses: { custom: null, local: '192.168.50.253', public: null },
    displayName: 'Home NAS',
    fingerprint: TEST_FINGERPRINT,
    hostId: 'host-nas',
    hostRole: null,
    lastConnectedMs: 40_000,
    libraryId: 'lib-1',
    libraryName: 'Photos',
    pairedAtMs: 40_000,
    port: 8443,
    role: 'owner',
    ...overrides,
  };
}

/** Fake UDP socket for deterministic `MdnsHostBrowser` tests with zero real network I/O. */
function makeFakeBrowser() {
  const state = { binds: 0, closes: 0, isOpen: false, onQuery: null as (() => void) | null };
  const createSocket = (): Socket => {
    let onListening: (() => void) | null = null;
    const socket = {
      addMembership: vi.fn(),
      bind: () => {
        state.binds += 1;
        state.isOpen = true;
        queueMicrotask(() => onListening?.());
        return socket;
      },
      close: () => {
        state.closes += 1;
        state.isOpen = false;
      },
      on: (event: string, listener: () => void) => {
        if (event === 'listening') {
          onListening = listener;
        }
        return socket;
      },
      send: (
        _packet: Buffer,
        _port: number,
        _address: string,
        callback?: (error: Error | null) => void,
      ) => {
        state.onQuery?.();
        queueMicrotask(() => callback?.(null));
      },
      setMulticastInterface: vi.fn(),
      setMulticastLoopback: vi.fn(),
      unref: () => socket,
    };
    return socket as unknown as Socket;
  };
  const browser = new MdnsHostBrowser({
    createSocket,
    listIpv4Interfaces: () => ['192.168.50.10'],
    now: () => 50_000,
  });
  return { browser, state };
}

describe('HostManager discovery leases and on-demand rediscovery', () => {
  test('shares one mDNS browser across UI and offline-host leases without stopping early', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'prism-host-leases-'));
    onTestFinished(() => rm(dir, { force: true, recursive: true }));

    const { browser, state } = makeFakeBrowser();
    const manager = new HostManager({
      dataDirectory: dir,
      mdnsBrowser: browser,
      prismVersion: '0.21.0',
    });
    onTestFinished(() => manager.close());

    expect(state.isOpen).toBe(false);

    const releaseOffline = manager.discovery.retainForOfflineHost();
    expect(state.isOpen).toBe(true);
    expect(state.binds).toBe(1);

    // Opening and closing a discovery UI does not stop discovery while the offline host needs it.
    manager.startDiscovery();
    manager.stopDiscovery();
    expect(state.isOpen).toBe(true);
    expect(state.closes).toBe(0);

    // Releasing the last holder stops the browser cleanly (and double release is a no-op).
    releaseOffline();
    releaseOffline();
    expect(state.isOpen).toBe(false);
    expect(state.closes).toBe(1);
  });

  test('rediscovers a host whose DHCP IP changed during pool connect and reconnect, persists it, and stops mDNS', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'prism-host-rediscover-'));
    onTestFinished(() => rm(dir, { force: true, recursive: true }));

    const { browser, state } = makeFakeBrowser();
    const triedOrigins: string[] = [];
    let activeOrigin = 'https://192.168.50.108:8443';
    const manager = new HostManager({
      connectClient: ({ origin }) => {
        triedOrigins.push(origin);
        return origin === activeOrigin
          ? Promise.resolve(fakeClientFor(origin))
          : Promise.reject(new SyncTransportError('timeout', `Unreachable: ${origin}`));
      },
      dataDirectory: dir,
      discoverTimeoutMs: 500,
      mdnsBrowser: browser,
      prismVersion: '0.21.0',
    });
    onTestFinished(() => manager.close());

    await manager.store.upsertSavedHost(makeSavedNas());

    state.onQuery = () => {
      browser.handlePacket(
        announcementOfNas({ address: '192.168.50.108', port: 8443 }),
        '192.168.50.108',
      );
    };

    expect(state.isOpen).toBe(false);
    const client = await manager.pool.getClient('host-nas');
    expect((client as unknown as FakePooledClient).origin).toBe('https://192.168.50.108:8443');
    expect(triedOrigins).toEqual(['https://192.168.50.253:8443', 'https://192.168.50.108:8443']);
    expect(state.isOpen).toBe(false);

    await manager.flush();
    expect((await manager.store.getSavedHost('host-nas'))?.addresses.local).toBe('192.168.50.108');

    // A second DHCP change while pooled evicts the dead session, rediscovers, and succeeds.
    activeOrigin = 'https://192.168.50.199:8443';
    state.onQuery = () => {
      browser.handlePacket(
        announcementOfNas({ address: '192.168.50.199', port: 8443 }),
        '192.168.50.199',
      );
    };
    const result = await manager.pool.withClient('host-nas', (pooled) => {
      const { origin } = pooled as unknown as FakePooledClient;
      return origin === activeOrigin
        ? Promise.resolve(origin)
        : Promise.reject(new SyncTransportError('connection-closed', 'Dropped.'));
    });
    expect(result).toBe('https://192.168.50.199:8443');
    expect(state.isOpen).toBe(false);
    await manager.flush();
    expect((await manager.store.getSavedHost('host-nas'))?.addresses.local).toBe('192.168.50.199');
  });

  test('preserves pin-mismatch when rediscovery finds no real host', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'prism-host-pin-'));
    onTestFinished(() => rm(dir, { force: true, recursive: true }));

    const { browser, state } = makeFakeBrowser();
    const manager = new HostManager({
      connectClient: ({ origin }) =>
        origin.includes('impostor.example')
          ? Promise.reject(new SyncTransportError('pin-mismatch', 'Wrong host key.'))
          : Promise.reject(new SyncTransportError('timeout', 'Unreachable.')),
      dataDirectory: dir,
      discoverTimeoutMs: 500,
      mdnsBrowser: browser,
      prismVersion: '0.21.0',
    });
    onTestFinished(() => manager.close());

    await manager.store.getOrCreateIdentity();
    await manager.store.upsertSavedHost(
      makeSavedNas({
        addresses: { custom: 'impostor.example', local: '192.168.50.253', public: null },
      }),
    );

    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });

    const caught = manager.pool.getClient('host-nas').catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(500);
    await expect(caught).resolves.toMatchObject({ code: 'pin-mismatch' });
    expect(state.isOpen).toBe(false);
  });
});
