import { pairAndConfigureLibrary } from '#__tests__/test-media';
import { HOST_MANAGEMENT_PATHS, startPrismHost } from '#index';
import { cleanupTempDirs, makeTrackedTempDir } from '#server/__tests__/helpers';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';

const tempDirs: string[] = [];

afterEach(() => {
  cleanupTempDirs(tempDirs);
});

it('says why a host can’t become a mirror, and stays as it was', async () => {
  const host = await startPrismHost({
    announce: false,
    dataDir: makeTrackedTempDir(tempDirs),
    heartbeatIntervalMs: 0,
    host: '127.0.0.1',
    inProcessCatalog: true,
    port: 0,
    snapshotIntervalMs: 0,
  });
  const libraryRoot = makeTrackedTempDir(tempDirs);
  const { client } = await pairAndConfigureLibrary(host, libraryRoot, 'owner-mac');
  const makeMirror = (options: { folder: string; primaryOrigin: string }) =>
    client.requestJson({
      body: { code: '123456', ...options },
      method: 'POST',
      path: HOST_MANAGEMENT_PATHS.libraryMirror,
    });
  const folder = makeTrackedTempDir(tempDirs);
  try {
    await expect(
      makeMirror({ folder: path.join(folder, 'missing'), primaryOrigin: 'https://127.0.0.1:1' }),
    ).rejects.toMatchObject({ status: 404 });
    // Nothing answers on port 1.
    await expect(
      makeMirror({ folder, primaryOrigin: 'https://127.0.0.1:1' }),
    ).rejects.toMatchObject({ status: 502 });
    await expect(makeMirror({ folder, primaryOrigin: 'http://127.0.0.1:1' })).rejects.toMatchObject(
      { status: 400 },
    );

    expect(host.identity.role).toBe('read-only');
    await expect(
      client.requestJson({ method: 'GET', path: HOST_MANAGEMENT_PATHS.libraryMirror }),
    ).rejects.toMatchObject({ status: 409 });
  } finally {
    await client.close();
    await host.close();
  }
});
