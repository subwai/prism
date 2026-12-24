import { createFakeRouteHarness } from '#server/__tests__/fake-route';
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
  const location = makeTrackedTempDir(tempDirs);
  const harness = createFakeRouteHarness();
  try {
    const ownerFp = harness.pairDevice({ deviceId: 'owner-mac', role: 'owner' });
    const makeMirror = (change: object) =>
      harness.call({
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
        peerFingerprint: ownerFp,
      });

    expect(await makeMirror({ location: path.join(location, 'missing') })).toMatchObject({
      status: 404,
    });
    expect(await makeMirror({})).toMatchObject({
      error: expect.stringContaining('can’t reach the primary'),
      status: 502,
    });
    for (const change of [
      { primaryOrigins: ['http://127.0.0.1:1'] },
      { folderName: '../Photos' },
      { folderName: 'a:b' },
    ]) {
      expect(await makeMirror(change)).toMatchObject({ status: 400 });
    }
    expect(await readdir(location)).toEqual([]);
    expect(harness.context.getHostIdentity().role).toBe('read-only');
    expect(
      await harness.call({
        method: 'GET',
        path: HOST_MANAGEMENT_PATHS.libraryMirror,
        peerFingerprint: ownerFp,
      }),
    ).toMatchObject({ status: 409 });
  } finally {
    harness.close();
  }
});
