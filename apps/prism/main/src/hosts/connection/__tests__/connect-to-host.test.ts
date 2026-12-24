import { connectToHost } from '#hosts/connection/connect-to-host';
import { SyncTransportError } from '@prism/sync';
import { expect, test } from 'vitest';

const HOST = {
  addresses: { custom: 'photos.example', local: '192.168.1.20', public: '203.0.113.7' },
  displayName: 'Studio',
  port: 8443,
};

/** Connects to `HOST`, whose addresses fail as `failures` says, by host name. */
async function connect(failures: Record<string, Error>, signal?: AbortSignal) {
  const tried: string[] = [];
  const connected = connectToHost({
    connect: (origin) => {
      const { hostname } = new URL(origin);
      tried.push(hostname);
      const failure = failures[hostname];
      return failure ? Promise.reject(failure) : Promise.resolve(hostname);
    },
    host: HOST,
    signal,
  });
  const result = await connected.catch((error: unknown) => error);
  return { result, tried };
}

const UNREACHABLE = new Error('unreachable');

test('uses the first address that answers', async () => {
  expect(await connect({ '192.168.1.20': UNREACHABLE })).toEqual({
    result: 'photos.example',
    tried: ['192.168.1.20', 'photos.example'],
  });
});

test('says another computer answered rather than that the last address is unreachable', async () => {
  const wrongKey = new SyncTransportError('pin-mismatch', 'Wrong key.');
  const { result, tried } = await connect({
    '192.168.1.20': wrongKey,
    '203.0.113.7': UNREACHABLE,
    'photos.example': UNREACHABLE,
  });
  expect(result).toBe(wrongKey);
  expect(tried).toHaveLength(3);
});

test('tries no other address once it is aborted', async () => {
  const aborted = new SyncTransportError('aborted', 'Stopped.');
  expect(await connect({ '192.168.1.20': aborted })).toEqual({
    result: aborted,
    tried: ['192.168.1.20'],
  });
  const { result, tried } = await connect({}, AbortSignal.abort());
  expect(result).toMatchObject({ code: 'aborted' });
  expect(tried).toEqual([]);
});

test('says so if the host has no address saved', async () => {
  const addresses = { custom: null, local: null, public: null };
  await expect(
    connectToHost({
      connect: () => Promise.resolve(),
      host: { ...HOST, addresses },
      signal: undefined,
    }),
  ).rejects.toThrow('No network address saved for host "Studio".');
});
