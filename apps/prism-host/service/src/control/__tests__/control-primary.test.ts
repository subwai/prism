import { requirePresent } from '#__tests__/test-media';
import { sendControlHttp } from '#control/__tests__/helpers';
import { HOST_CONTROL_PATHS } from '#control/types';
import { cleanupTempDirs, makeTrackedTempDir } from '#server/__tests__/helpers';
import { startPrismHost } from '#server/host-server';
import { afterEach, expect, onTestFinished, test } from 'vitest';

const tempDirs: string[] = [];

afterEach(() => {
  cleanupTempDirs(tempDirs);
});

test('makes the host the primary, once, for someone at the host with no device paired', async () => {
  const libraryRoot = makeTrackedTempDir(tempDirs);
  const host = await startPrismHost({
    allowedBrowseRoots: [libraryRoot],
    announce: false,
    controlHeartbeatIntervalMs: 0,
    controlServer: true,
    dataDir: makeTrackedTempDir(tempDirs),
    host: '127.0.0.1',
    inProcessCatalog: true,
    port: 0,
    snapshotIntervalMs: 0,
  });
  onTestFinished(() => host.close());
  const { port, token } = requirePresent(host.controlServer, 'host.controlServer');
  const send = (method: string, path: string, body?: object) =>
    sendControlHttp({ body: body && JSON.stringify(body), method, path, port, token });
  const makePrimary = () => send('POST', HOST_CONTROL_PATHS.libraryPrimary);

  // Without a library, there is nothing to be the primary of.
  expect(await makePrimary()).toMatchObject({ status: 409 });
  await send('PUT', HOST_CONTROL_PATHS.libraryRoot, { path: libraryRoot });

  expect(await makePrimary()).toMatchObject({ json: { hostRole: 'primary' }, status: 200 });
  expect(await send('GET', HOST_CONTROL_PATHS.status)).toMatchObject({ json: { role: 'primary' } });
  // Its library is open as a primary's, which takes devices' edits.
  expect(host.library?.primary).toBeTruthy();
  expect(await makePrimary()).toMatchObject({ status: 409 });
});
