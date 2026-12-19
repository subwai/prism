import { makeSolidPng, pairAndConfigureLibrary, requirePresent } from '#__tests__/test-media';
import { startPrismHost } from '#index';
import { cleanupTempDirs, makeTrackedTempDir } from '#server/__tests__/helpers';
import {
  HOST_API_PATHS,
  HostStatusSchema,
  Http2SyncClient,
  SnapshotMetadataSchema,
} from '@prism/sync';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const tempDirs: string[] = [];

afterEach(() => {
  cleanupTempDirs(tempDirs);
});

describe('PrismHost restart persistence', () => {
  it('automatically resumes the configured read-only library and persisted snapshot across restarts', async () => {
    const dataDir = makeTrackedTempDir(tempDirs, 'prism-host-restart-data-');
    const libraryRoot = makeTrackedTempDir(tempDirs, 'prism-host-restart-photos-');
    writeFileSync(path.join(libraryRoot, 'sunrise.png'), makeSolidPng(200, 150, [240, 160, 40]));

    let expectedEpoch = '';
    let expectedSha256 = '';
    let hostFingerprint = '';
    let savedOwnerIdentity;

    const firstHost = await startPrismHost({
      allowedBrowseRoots: [libraryRoot],
      announce: false,
      dataDir,
      heartbeatIntervalMs: 0,
      host: '127.0.0.1',
      inProcessCatalog: true,
      port: 0,
      snapshotIntervalMs: 0,
    });
    try {
      hostFingerprint = firstHost.identity.spkiFingerprint;
      const { client, ownerIdentity } = await pairAndConfigureLibrary(
        firstHost,
        libraryRoot,
        'owner-restart-1',
      );
      savedOwnerIdentity = ownerIdentity;
      try {
        const meta = await client.requestJson({
          method: 'GET',
          path: HOST_API_PATHS.snapshotMeta,
          schema: SnapshotMetadataSchema,
        });
        expectedEpoch = meta.body.catalogEpoch;
        expectedSha256 = meta.body.sha256;
      } finally {
        await client.close();
      }
    } finally {
      await firstHost.close();
    }

    const secondHost = await startPrismHost({
      allowedBrowseRoots: [libraryRoot],
      announce: false,
      dataDir,
      heartbeatIntervalMs: 0,
      host: '127.0.0.1',
      inProcessCatalog: true,
      port: 0,
      snapshotIntervalMs: 0,
    });
    try {
      expect(secondHost.identity.libraryVolumeId).not.toBeNull();
      expect(secondHost.identity.libraryRootFileId).not.toBeNull();
      await requirePresent(secondHost.library, 'secondHost.library').waitUntilReady();

      const client = await Http2SyncClient.connect({
        clientIdentity: savedOwnerIdentity,
        mode: { expectedHostFingerprint: hostFingerprint, kind: 'pinned' },
        origin: secondHost.origin,
      });
      try {
        const status = await client.requestJson({
          method: 'GET',
          path: HOST_API_PATHS.status,
          schema: HostStatusSchema,
        });
        expect(status.body.libraryOnline).toBe(true);
        expect(status.body.catalogEpoch).toBe(expectedEpoch);

        const meta = await client.requestJson({
          method: 'GET',
          path: HOST_API_PATHS.snapshotMeta,
          schema: SnapshotMetadataSchema,
        });
        expect(meta.body.catalogEpoch).toBe(expectedEpoch);
        expect(meta.body.sha256).toBe(expectedSha256);
      } finally {
        await client.close();
      }
    } finally {
      await secondHost.close();
    }
  });
});
