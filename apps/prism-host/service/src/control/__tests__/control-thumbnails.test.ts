import { makeSolidPng, requirePresent } from '#__tests__/test-media';
import { sendControlHttp } from '#control/__tests__/helpers';
import { HOST_CONTROL_PATHS, type HostControlStatus } from '#control/types';
import { cleanupTempDirs, makeTrackedTempDir } from '#server/__tests__/helpers';
import { type PrismHost, startPrismHost } from '#server/host-server';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';

const tempDirs: string[] = [];
const hosts: PrismHost[] = [];

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.close()));
  cleanupTempDirs(tempDirs);
});

/** Starts a host without a library, and returns a way to call its control API. */
async function startHostWithControl() {
  const libraryRoot = makeTrackedTempDir(tempDirs, 'prism-host-thumbnails-photos-');
  const host = await startPrismHost({
    allowedBrowseRoots: [libraryRoot],
    announce: false,
    controlHeartbeatIntervalMs: 0,
    controlServer: true,
    dataDir: makeTrackedTempDir(tempDirs, 'prism-host-thumbnails-data-'),
    host: '127.0.0.1',
    inProcessCatalog: true,
    port: 0,
    snapshotIntervalMs: 0,
  });
  hosts.push(host);
  const { port, token } = requirePresent(host.controlServer, 'host.controlServer');
  const send = (method: string, controlPath: string, body?: unknown) =>
    sendControlHttp({
      body: body === undefined ? undefined : JSON.stringify(body),
      method,
      path: controlPath,
      port,
      token,
    });
  return {
    clearThumbnails: () => send('DELETE', HOST_CONTROL_PATHS.thumbnails),
    libraryRoot,
    send,
    storedThumbnails: async () => {
      const { json } = await send('GET', HOST_CONTROL_PATHS.status);
      return (json as HostControlStatus).storedThumbnails;
    },
  };
}

test('makes every thumbnail once told to, and deletes them when asked', async () => {
  const host = await startHostWithControl();
  writeFileSync(path.join(host.libraryRoot, 'alpha.png'), makeSolidPng(64, 48, [40, 120, 210]));
  await host.send('PUT', HOST_CONTROL_PATHS.libraryRoot, { path: host.libraryRoot });
  expect(await host.storedThumbnails()).toEqual({ bytes: 0, count: 0 });

  await host.send('PUT', HOST_CONTROL_PATHS.settings, { makeAllThumbnails: true });
  await vi.waitFor(async () => {
    expect(await host.storedThumbnails()).toMatchObject({ count: 1 });
  });

  // Turned off first, or it would make them again at once.
  await host.send('PUT', HOST_CONTROL_PATHS.settings, { makeAllThumbnails: false });
  expect(await host.clearThumbnails()).toMatchObject({ json: { cleared: true }, status: 200 });
  expect(await host.storedThumbnails()).toEqual({ bytes: 0, count: 0 });
});

test('has no thumbnails to delete before a library is chosen', async () => {
  const host = await startHostWithControl();
  expect(await host.storedThumbnails()).toBeNull();
  expect(await host.clearThumbnails()).toMatchObject({ status: 409 });
});
