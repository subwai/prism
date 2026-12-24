import { createFakeRouteHarness } from '#server/__tests__/fake-route';
import { cleanupTempDirs, makeTrackedTempDir } from '#server/__tests__/helpers';
import { HOST_API_PATHS, HOST_MANAGEMENT_PATHS } from '@prism/sync';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const tempDirs: string[] = [];

afterEach(() => {
  cleanupTempDirs(tempDirs);
});

describe('host folder browser and library root routes', () => {
  it('requires an owner, browses allowed roots, and persists the selected library root', async () => {
    const browseRoot = makeTrackedTempDir(tempDirs, 'prism-host-library-root-');
    const libraryFolder = path.join(browseRoot, 'Family Photos');
    mkdirSync(path.join(libraryFolder, '2026'), { recursive: true });

    const harness = createFakeRouteHarness({ allowedBrowseRoots: [browseRoot] });
    try {
      const ownerFp = harness.pairDevice({ deviceId: 'owner-1', role: 'owner' });
      const viewerFp = harness.pairDevice({ deviceId: 'viewer-1', role: 'viewer' });

      expect(
        await harness.call({
          body: { path: null },
          method: 'POST',
          path: HOST_API_PATHS.foldersBrowse,
          peerFingerprint: viewerFp,
        }),
      ).toMatchObject({ status: 403 });

      const browsed = await harness.call({
        body: { path: browseRoot },
        method: 'POST',
        path: HOST_API_PATHS.foldersBrowse,
        peerFingerprint: ownerFp,
      });
      expect(browsed).toMatchObject({
        body: { entries: [{ hasSubfolders: true, name: 'Family Photos' }] },
        status: 200,
      });

      expect(
        await harness.call({
          body: { path: `${browseRoot}/../etc` },
          method: 'POST',
          path: HOST_API_PATHS.foldersBrowse,
          peerFingerprint: ownerFp,
        }),
      ).toMatchObject({ status: 400 });

      const setRoot = await harness.call({
        body: { path: libraryFolder },
        method: 'PUT',
        path: HOST_MANAGEMENT_PATHS.libraryRoot,
        peerFingerprint: ownerFp,
      });
      expect(setRoot).toMatchObject({
        body: {
          libraryId: expect.any(String),
          libraryRootPath: path.resolve(libraryFolder),
        },
        status: 200,
      });
      expect(harness.libraryConfiguredCount()).toBe(1);
      expect(harness.stateChangedCount()).toBe(1);

      const readRoot = await harness.call({
        method: 'GET',
        path: HOST_MANAGEMENT_PATHS.libraryRoot,
        peerFingerprint: ownerFp,
      });
      expect(readRoot).toMatchObject({ body: setRoot.body, status: 200 });
    } finally {
      harness.close();
    }
  });
});
