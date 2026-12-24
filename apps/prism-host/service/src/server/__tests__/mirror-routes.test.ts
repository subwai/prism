import { pairAndConfigureLibrary } from '#__tests__/test-media';
import { startPrismHost } from '#index';
import { cleanupTempDirs, makeTrackedTempDir } from '#server/__tests__/helpers';
import { HOST_MANAGEMENT_PATHS } from '@prism/sync';
import { readdir } from 'node:fs/promises';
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
  const location = makeTrackedTempDir(tempDirs);
  const makeMirror = (change: object) =>
    client.requestJson({
      body: {
        code: '123456',
        folderName: 'Photos',
        location,
        primaryKey: 'sha256:00',
        // Nothing answers on port 1.
        primaryOrigins: ['https://127.0.0.1:1'],
        ...change,
      },
      method: 'POST',
      path: HOST_MANAGEMENT_PATHS.libraryMirror,
    });
  try {
    await expect(makeMirror({ location: path.join(location, 'missing') })).rejects.toMatchObject({
      status: 404,
    });
    await expect(makeMirror({})).rejects.toMatchObject({
      message: expect.stringContaining('can’t reach the primary'),
      status: 502,
    });
    for (const change of [
      { primaryOrigins: ['http://127.0.0.1:1'] },
      { folderName: '../Photos' },
      { folderName: 'a:b' },
    ]) {
      await expect(makeMirror(change)).rejects.toMatchObject({ status: 400 });
    }
    expect(await readdir(location)).toEqual([]);

    expect(host.identity.role).toBe('read-only');
    await expect(
      client.requestJson({ method: 'GET', path: HOST_MANAGEMENT_PATHS.libraryMirror }),
    ).rejects.toMatchObject({ status: 409 });
  } finally {
    await client.close();
    await host.close();
  }
});
