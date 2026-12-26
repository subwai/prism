import type { HostWorkerConfig } from '#photos/host-config';
import type { HostCatalogStore } from '#photos/host-worker/catalog-store';
import { HostSyncClient } from '#photos/host-worker/sync-client';
import { type HostClientConnector, watchHostOffline } from '#photos/host-worker/sync-connection';
import {
  CHANGE_FORMAT_VERSION,
  HOST_API_PATHS,
  HOST_API_VERSION,
  type HostCapabilities,
  type HostEvent,
  NOTE_FORMAT_VERSION,
  SNAPSHOT_FORMAT_VERSION,
  type SyncTransportClient,
  SyncTransportError,
} from '@prism/sync';
import { describe, expect, onTestFinished, test, vi } from 'vitest';

const TEST_IDENTITY = { certificatePem: 'test-cert', privateKeyPem: 'test-key' };

const BASE_CONFIG: HostWorkerConfig = {
  addresses: { custom: null, local: '192.168.50.253', public: null },
  cacheDirectory: '/tmp/unused-cache',
  catalogFile: '/tmp/unused-catalog.db',
  deviceRole: 'owner',
  displayName: 'Home NAS',
  fingerprint: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
  hostId: 'host-1',
  hostRole: 'primary',
  identityFile: '/tmp/unused-identity.json',
  libraryId: 'lib-1',
  libraryName: 'Photos',
  otherHosts: [],
  port: 8443,
  prismVersion: '0.21.0',
};

const TEST_CAPABILITIES: HostCapabilities = {
  apiVersions: [HOST_API_VERSION],
  catalogEpoch: 'epoch-1',
  catalogMigrations: [],
  changeFormats: [CHANGE_FORMAT_VERSION],
  deviceRole: 'owner',
  hostRole: 'primary',
  libraryId: null,
  noteFormats: [NOTE_FORMAT_VERSION],
  prismVersion: '0.21.0',
  snapshotFormats: [SNAPSHOT_FORMAT_VERSION],
};

function makeStubCatalogStore(): HostCatalogStore {
  return {
    activity: () => ({ rebuildingTree: false, rebuildingViews: false }),
    isReadOnlyNewer: false,
    updateRequiredMessage: null,
  } as unknown as HostCatalogStore;
}

/** Fake connected transport whose event stream stays open until `drop()` or `signal` aborts. */
function createFakeConnectedClient() {
  let endStream: (() => void) | null = null;
  const close = vi.fn(() => {
    endStream?.();
    return Promise.resolve();
  });
  const client = {
    close,
    requestJson: vi.fn((request: { path: string }) => {
      if (request.path === HOST_API_PATHS.capabilities) {
        return Promise.resolve({ body: TEST_CAPABILITIES, headers: {}, status: 200 });
      }
      return Promise.reject(new Error(`Unexpected request: ${request.path}`));
    }),
    subscribeEvents: vi.fn(({ signal }: { signal?: AbortSignal }) => {
      const iterable: AsyncIterable<HostEvent> = {
        [Symbol.asyncIterator]: () => ({
          next: () =>
            new Promise<IteratorResult<HostEvent>>((resolve) => {
              if (signal?.aborted) {
                resolve({ done: true, value: undefined });
                return;
              }
              const done = () => {
                signal?.removeEventListener('abort', done);
                resolve({ done: true, value: undefined });
              };
              endStream = done;
              signal?.addEventListener('abort', done, { once: true });
            }),
        }),
      };
      return Promise.resolve(iterable);
    }),
  } as unknown as SyncTransportClient;
  return { client, close, drop: () => endStream?.() };
}

/** Flushes pending microtasks without advancing fake timers. */
async function flushMicrotasks(turns = 10): Promise<void> {
  for (let index = 0; index < turns; index += 1) {
    // eslint-disable-next-line no-await-in-loop
    await Promise.resolve();
  }
}

describe('HostSyncClient address rediscovery', () => {
  test('wakes from backoff immediately and connects to a newly discovered LAN IP', async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });

    const triedOrigins: string[] = [];
    const connected = createFakeConnectedClient();
    const connect: HostClientConnector = ({ origin }) => {
      triedOrigins.push(origin);
      return origin === 'https://192.168.50.108:8443'
        ? Promise.resolve(connected.client)
        : Promise.reject(new SyncTransportError('timeout', 'Unreachable.'));
    };

    const syncClient = new HostSyncClient({
      catalogStore: makeStubCatalogStore(),
      clientIdentity: TEST_IDENTITY,
      config: BASE_CONFIG,
      connect,
      initialBackoffMs: 30_000,
      maxBackoffMs: 30_000,
      onCatalogUpdated: vi.fn(),
    });
    onTestFinished(() => syncClient.close());

    const offlineTransitions: boolean[] = [];
    watchHostOffline(syncClient.onStatusChange, (offline) => offlineTransitions.push(offline));

    syncClient.start();
    await flushMicrotasks();

    expect(syncClient.status().kind).toBe('offline');
    expect(offlineTransitions).toEqual([true]);
    expect(triedOrigins).toEqual(['https://192.168.50.253:8443']);

    // Identical addresses do not wake the backoff.
    syncClient.updateAddresses({ addresses: BASE_CONFIG.addresses, port: BASE_CONFIG.port });
    await flushMicrotasks();
    expect(triedOrigins).toEqual(['https://192.168.50.253:8443']);

    // Delivering the new mDNS IP wakes the loop immediately without advancing the 30 s timer.
    syncClient.updateAddresses({
      addresses: { custom: null, local: '192.168.50.108', public: null },
      port: 8443,
    });
    await flushMicrotasks();

    expect(syncClient.status()).toEqual({ kind: 'online' });
    expect(offlineTransitions).toEqual([true, false]);
    expect(triedOrigins).toEqual(['https://192.168.50.253:8443', 'https://192.168.50.108:8443']);
  });

  test('aborts an in-flight connect attempt against a hanging dead IP when new addresses arrive', async () => {
    const triedOrigins: string[] = [];
    const connected = createFakeConnectedClient();
    const connect: HostClientConnector = ({ origin, signal }) => {
      triedOrigins.push(origin);
      if (origin === 'https://192.168.50.108:8443') {
        return Promise.resolve(connected.client);
      }
      return new Promise((_resolve, reject) => {
        signal.addEventListener(
          'abort',
          () => reject(new SyncTransportError('aborted', 'Aborted.')),
          { once: true },
        );
      });
    };

    const syncClient = new HostSyncClient({
      catalogStore: makeStubCatalogStore(),
      clientIdentity: TEST_IDENTITY,
      config: BASE_CONFIG,
      connect,
      onCatalogUpdated: vi.fn(),
    });
    onTestFinished(() => syncClient.close());

    syncClient.start();
    await flushMicrotasks();
    expect(triedOrigins).toEqual(['https://192.168.50.253:8443']);
    expect(syncClient.status()).toEqual({ kind: 'connecting' });

    syncClient.updateAddresses({
      addresses: { custom: null, local: '192.168.50.108', public: null },
      port: 8443,
    });
    await flushMicrotasks();

    expect(syncClient.status()).toEqual({ kind: 'online' });
    expect(triedOrigins).toEqual(['https://192.168.50.253:8443', 'https://192.168.50.108:8443']);
  });

  test('keeps an active connection open when addresses update and uses the new IP after a drop', async () => {
    const triedOrigins: string[] = [];
    const first = createFakeConnectedClient();
    const second = createFakeConnectedClient();
    const connect: HostClientConnector = ({ origin }) => {
      triedOrigins.push(origin);
      if (origin === 'https://192.168.50.253:8443') {
        return Promise.resolve(first.client);
      }
      if (origin === 'https://192.168.50.108:8443') {
        return Promise.resolve(second.client);
      }
      return Promise.reject(new SyncTransportError('timeout', 'Unreachable.'));
    };

    const syncClient = new HostSyncClient({
      catalogStore: makeStubCatalogStore(),
      clientIdentity: TEST_IDENTITY,
      config: BASE_CONFIG,
      connect,
      initialBackoffMs: 0,
      onCatalogUpdated: vi.fn(),
    });
    onTestFinished(() => syncClient.close());

    syncClient.start();
    await flushMicrotasks();
    expect(syncClient.status()).toEqual({ kind: 'online' });
    expect(syncClient.getClient()).toBe(first.client);

    syncClient.updateAddresses({
      addresses: { custom: null, local: '192.168.50.108', public: null },
      port: 8443,
    });
    await flushMicrotasks();
    expect(first.close).not.toHaveBeenCalled();
    expect(syncClient.getClient()).toBe(first.client);

    first.drop();
    await vi.waitFor(() => expect(syncClient.getClient()).toBe(second.client), { interval: 5 });
    expect(triedOrigins).toEqual(['https://192.168.50.253:8443', 'https://192.168.50.108:8443']);
  });
});
