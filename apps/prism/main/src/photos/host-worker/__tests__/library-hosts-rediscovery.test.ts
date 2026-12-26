import { type HostWorkerConfig, parseHostAddressUpdates } from '#photos/host-config';
import { LibraryHosts } from '#photos/host-worker/library-hosts';
import type { HostClientConnector, HostSyncStatus } from '#photos/host-worker/sync-connection';
import { Listeners } from '@prism/shared';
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

const MIRROR_CAPABILITIES: HostCapabilities = {
  apiVersions: [HOST_API_VERSION],
  catalogEpoch: 'epoch-1',
  catalogMigrations: [],
  changeFormats: [CHANGE_FORMAT_VERSION],
  deviceRole: 'owner',
  hostRole: 'mirror',
  libraryId: 'lib-1',
  noteFormats: [NOTE_FORMAT_VERSION],
  prismVersion: '0.21.0',
  snapshotFormats: [SNAPSHOT_FORMAT_VERSION],
};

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
  otherHosts: [
    {
      addresses: { custom: null, local: '192.168.50.12', public: null },
      displayName: 'Attic Mirror',
      fingerprint: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
      hostId: 'mirror-1',
      port: 8443,
    },
  ],
  port: 8443,
  prismVersion: '0.21.0',
};

function createFakeMirrorClient(): SyncTransportClient {
  return {
    close: vi.fn(() => Promise.resolve()),
    requestJson: vi.fn((request: { path: string }) =>
      request.path === HOST_API_PATHS.capabilities
        ? Promise.resolve({ body: MIRROR_CAPABILITIES, headers: {}, status: 200 })
        : Promise.reject(new Error(`Unexpected request: ${request.path}`)),
    ),
    subscribeEvents: vi.fn(({ signal }: { signal?: AbortSignal }) => {
      const iterable: AsyncIterable<HostEvent> = {
        [Symbol.asyncIterator]: () => ({
          next: () =>
            new Promise<IteratorResult<HostEvent>>((resolve) => {
              if (signal?.aborted) {
                resolve({ done: true, value: undefined });
                return;
              }
              signal?.addEventListener('abort', () => resolve({ done: true, value: undefined }), {
                once: true,
              });
            }),
        }),
      };
      return Promise.resolve(iterable);
    }),
  } as unknown as SyncTransportClient;
}

async function flushMicrotasks(turns = 10): Promise<void> {
  for (let index = 0; index < turns; index += 1) {
    // eslint-disable-next-line no-await-in-loop
    await Promise.resolve();
  }
}

describe('LibraryHosts mirror address rediscovery', () => {
  test('updates a mirror’s IP and wakes retry while the library’s own host is offline', async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });

    const statuses = new Listeners<HostSyncStatus>();
    const triedOrigins: string[] = [];
    const mirrorClient = createFakeMirrorClient();
    const connect: HostClientConnector = ({ origin }) => {
      triedOrigins.push(origin);
      return origin === 'https://192.168.50.77:8443'
        ? Promise.resolve(mirrorClient)
        : Promise.reject(new SyncTransportError('timeout', 'Unreachable.'));
    };

    const hosts = new LibraryHosts({
      clientIdentity: TEST_IDENTITY,
      config: BASE_CONFIG,
      connect,
      retryMs: 30_000,
      syncClient: {
        getClient: () => null,
        onStatusChange: (listener) => statuses.add(listener),
      },
    });
    onTestFinished(() => hosts.close());

    statuses.tell({ kind: 'offline', reason: 'unreachable' });
    await flushMicrotasks();
    expect(triedOrigins).toEqual(['https://192.168.50.12:8443']);
    expect(hosts.otherHostName()).toBeNull();

    // Deliver the mirror's new mDNS IP -> wakes from 30 s retry timer and connects immediately.
    hosts.updateHostAddresses([
      {
        addresses: { custom: null, local: '192.168.50.77', public: null },
        hostId: 'mirror-1',
        port: 8443,
      },
    ]);
    await flushMicrotasks();

    expect(hosts.otherHostName()).toBe('Attic Mirror');
    expect(triedOrigins).toEqual(['https://192.168.50.12:8443', 'https://192.168.50.77:8443']);
  });
});

describe('parseHostAddressUpdates', () => {
  test('validates updated host addresses from main and rejects malformed payloads', () => {
    const valid = [
      {
        addresses: { custom: null, local: '192.168.50.108', public: null },
        hostId: 'host-1',
        port: 8443,
      },
    ];
    expect(parseHostAddressUpdates(valid)).toEqual(valid);
    expect(() => parseHostAddressUpdates([{ ...valid[0], hostId: '' }])).toThrow();
    expect(() => parseHostAddressUpdates([{ ...valid[0], port: 70_000 }])).toThrow();
  });
});
