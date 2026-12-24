import { pairAndConfigureLibrary } from '#__tests__/test-media';
import { HOST_MANAGEMENT_PATHS, type PrismHost, startPrismHost } from '#index';
import { makeTestFolder } from '#mirror/__tests__/test-mirror';
import { MEDIA } from '#notes/__tests__/primary-library';
import type { TestDevice } from '#notes/__tests__/test-notes';
import { signOwnersFirstRecord } from '#operations/__tests__/test-operations';
import { Http2SyncClient } from '@prism/sync';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { onTestFinished } from 'vitest';

/** Starts a real host that a mirror or a primary can be, and closes it with the test. */
export async function startHost(dataDir: string, options: { controlServer?: boolean } = {}) {
  const host = await startPrismHost({
    announce: false,
    dataDir,
    heartbeatIntervalMs: 0,
    host: '127.0.0.1',
    inProcessCatalog: true,
    mirrorCheckIntervalMs: 50,
    port: 0,
    snapshotIntervalMs: 0,
    ...options,
  });
  onTestFinished(() => host.close());
  return host;
}

/** A primary host of a new library that holds one photo, and its owner's connection to it. */
export async function startPrimary() {
  const library = await makeTestFolder();
  await mkdir(path.join(library, 'Trips'));
  await writeFile(path.join(library, 'Trips/beach.jpg'), MEDIA.photo);
  const dataDir = await makeTestFolder();
  const host = await startHost(dataDir);
  const { client, ownerIdentity } = await pairAndConfigureLibrary(host, library, 'owner-mac');
  onTestFinished(() => client.close());
  const owner: TestDevice = { deviceId: 'owner-mac', identity: ownerIdentity, nextSequence: 1 };
  const record = signOwnersFirstRecord({
    hostKey: host.identity.spkiFingerprint,
    libraryId: host.library?.libraryId ?? '',
    owner,
  });
  await client.requestJson({
    body: { record },
    method: 'POST',
    path: HOST_MANAGEMENT_PATHS.libraryPrimary,
  });
  await host.library?.waitUntilReady();
  return { client, dataDir, host, library, owner, record };
}

/** The connection of an owner already paired with `host`. */
export async function connectOwner(host: PrismHost, { identity }: TestDevice) {
  const client = await Http2SyncClient.connect({
    clientIdentity: identity,
    mode: { expectedHostFingerprint: host.identity.spkiFingerprint, kind: 'pinned' },
    origin: host.origin,
  });
  onTestFinished(() => client.close());
  return client;
}
