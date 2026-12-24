import { startPrismHost } from '#index';
import {
  cleanupTempDirs,
  makeTrackedTempDir,
  pairClientOverHttp2,
} from '#server/__tests__/helpers';
import {
  generateDeviceIdentity,
  HOST_API_PATHS,
  HOST_MANAGEMENT_PATHS,
  HostFolderBrowseResponseSchema,
  HostStatusSchema,
  Http2SyncClient,
  LibraryRootResponseSchema,
} from '@prism/sync';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const tempDirs: string[] = [];

afterEach(() => {
  cleanupTempDirs(tempDirs);
});

describe('PrismHost folder browser and library root endpoints', () => {
  it('browses host folders safely and persists the owner-selected library root', async () => {
    const dataDir = makeTrackedTempDir(tempDirs);
    const browseRoot = makeTrackedTempDir(tempDirs, 'prism-host-library-root-');
    const libraryFolder = path.join(browseRoot, 'Family Photos');
    mkdirSync(path.join(libraryFolder, '2026'), { recursive: true });

    const host = await startPrismHost({
      allowedBrowseRoots: [browseRoot],
      announce: false,
      dataDir,
      host: '127.0.0.1',
      port: 0,
    });

    try {
      const ownerIdentity = generateDeviceIdentity({ commonName: 'Owner' });
      await pairClientOverHttp2({
        clientIdentity: ownerIdentity,
        code: host.initialSetupCode ?? '',
        deviceId: 'owner-1',
        deviceName: 'Owner Mac',
        origin: host.origin,
      });

      const ownerClient = await Http2SyncClient.connect({
        clientIdentity: ownerIdentity,
        mode: { expectedHostFingerprint: host.identity.spkiFingerprint, kind: 'pinned' },
        origin: host.origin,
      });

      try {
        const roots = await ownerClient.requestJson({
          body: { path: null },
          method: 'POST',
          path: HOST_API_PATHS.foldersBrowse,
          schema: HostFolderBrowseResponseSchema,
        });
        expect(roots.body.entries).toHaveLength(1);

        const browsed = await ownerClient.requestJson({
          body: { path: browseRoot },
          method: 'POST',
          path: HOST_API_PATHS.foldersBrowse,
          schema: HostFolderBrowseResponseSchema,
        });
        expect(browsed.body.entries[0]?.name).toBe('Family Photos');
        expect(browsed.body.entries[0]?.hasSubfolders).toBe(true);

        // Traversal and NUL bytes are rejected with 400.
        await expect(
          ownerClient.requestJson({
            body: { path: `${browseRoot}/../etc` },
            method: 'POST',
            path: HOST_API_PATHS.foldersBrowse,
          }),
        ).rejects.toMatchObject({ status: 400 });
        await expect(
          ownerClient.requestJson({
            body: { path: `${browseRoot}\0bad` },
            method: 'POST',
            path: HOST_API_PATHS.foldersBrowse,
          }),
        ).rejects.toMatchObject({ status: 400 });

        const setRoot = await ownerClient.requestJson({
          body: { path: libraryFolder },
          method: 'PUT',
          path: HOST_MANAGEMENT_PATHS.libraryRoot,
          schema: LibraryRootResponseSchema,
        });
        expect(setRoot.body.libraryRootPath).toBe(path.resolve(libraryFolder));
        expect(setRoot.body.libraryId).not.toBeNull();

        const readRoot = await ownerClient.requestJson({
          method: 'GET',
          path: HOST_MANAGEMENT_PATHS.libraryRoot,
          schema: LibraryRootResponseSchema,
        });
        expect(readRoot.body).toEqual(setRoot.body);

        const statusAfterRoot = await ownerClient.requestJson({
          method: 'GET',
          path: HOST_API_PATHS.status,
          schema: HostStatusSchema,
        });
        expect(statusAfterRoot.body.libraryOnline).toBe(true);
        expect(statusAfterRoot.body.libraryId).toBe(setRoot.body.libraryId);
      } finally {
        await ownerClient.close();
      }
    } finally {
      await host.close();
    }
  });
});
