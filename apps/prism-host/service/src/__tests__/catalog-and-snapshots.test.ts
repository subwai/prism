import {
  makeSolidPng,
  pairAndConfigureLibrary,
  readAllBytes,
  requirePresent,
} from '#__tests__/test-media';
import { startPrismHost } from '#index';
import { cleanupTempDirs, makeTrackedTempDir } from '#server/__tests__/helpers';
import { inspectIndexFile, restoreSnapshot } from '@prism/catalog';
import {
  buildSnapshotDownloadHeaders,
  type CatalogCatchUpCursor,
  CatalogChangesResponseSchema,
  HOST_API_PATHS,
  HostActivitySchema,
  HostCapabilitiesSchema,
  type HostEvent,
  HostEventSchema,
  HostStatusSchema,
  parseSnapshotResponseHeaders,
  SnapshotMetadataSchema,
} from '@prism/sync';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const tempDirs: string[] = [];

afterEach(() => {
  cleanupTempDirs(tempDirs);
});

describe('PrismHost catalog snapshots, paged changes, and live NDJSON events', () => {
  it('serves snapshots with resumable Range download, restoreSnapshot, live NDJSON events, and paged incremental changes without writing into the library', async () => {
    const dataDir = makeTrackedTempDir(tempDirs, 'prism-host-data-');
    const clientDir = makeTrackedTempDir(tempDirs, 'prism-host-client-');
    const libraryRoot = makeTrackedTempDir(tempDirs, 'prism-host-photos-');

    const albumDir = path.join(libraryRoot, '2026');
    mkdirSync(albumDir, { recursive: true });
    writeFileSync(path.join(albumDir, 'alpha.png'), makeSolidPng(640, 480, [40, 120, 210]));
    writeFileSync(path.join(albumDir, 'beta.png'), makeSolidPng(320, 240, [210, 90, 60]));

    const host = await startPrismHost({
      allowedBrowseRoots: [libraryRoot],
      announce: false,
      catalogChangeThrottleMs: 50,
      dataDir,
      heartbeatIntervalMs: 0,
      host: '127.0.0.1',
      inProcessCatalog: true,
      port: 0,
      snapshotIntervalMs: 0,
    });

    try {
      const { client } = await pairAndConfigureLibrary(host, libraryRoot, 'owner-snap-1');
      const runtime = requirePresent(host.library, 'host.library');

      try {
        // Phase 1 invariant: nothing is ever written into the photo library folder.
        expect(readdirSync(libraryRoot)).toEqual(['2026']);

        const capabilities = await client.requestJson({
          method: 'GET',
          path: HOST_API_PATHS.capabilities,
          schema: HostCapabilitiesSchema,
        });
        expect(capabilities.body.catalogEpoch).not.toBeNull();
        expect(capabilities.body.catalogMigrations.length).toBeGreaterThan(0);

        const status = await client.requestJson({
          method: 'GET',
          path: HOST_API_PATHS.status,
          schema: HostStatusSchema,
        });
        expect(status.body.libraryOnline).toBe(true);
        expect(status.body.catalogEpoch).toBe(capabilities.body.catalogEpoch);
        expect(status.body.latestChangeNumber).toBeGreaterThan(0);

        const activity = await client.requestJson({
          method: 'GET',
          path: HOST_API_PATHS.activity,
          schema: HostActivitySchema,
        });
        expect(activity.body.offline).toBe(false);
        // Nobody has looked at the photos yet, and the host isn't set to make every thumbnail.
        expect(activity.body.packedThumbnails).toBeNull();
        expect(runtime.thumbnails.stored().count).toBe(0);

        const { body: meta } = await client.requestJson({
          method: 'GET',
          path: HOST_API_PATHS.snapshotMeta,
          schema: SnapshotMetadataSchema,
        });
        expect(meta.catalogEpoch).toBe(capabilities.body.catalogEpoch);
        expect(meta.compressedBytes).toBeGreaterThan(0);

        const splitAt = Math.floor(meta.compressedBytes / 2);
        const part1Res = await client.openStream({
          headers: buildSnapshotDownloadHeaders({
            expectedEpoch: meta.catalogEpoch,
            range: { end: splitAt - 1, start: 0 },
          }),
          method: 'GET',
          path: HOST_API_PATHS.snapshotDownload,
        });
        expect(part1Res.status).toBe(206);
        expect(parseSnapshotResponseHeaders(part1Res.headers)?.contentRange).toEqual({
          end: splitAt - 1,
          start: 0,
          total: meta.compressedBytes,
        });
        const part1Bytes = await readAllBytes(part1Res.body);
        part1Res.close();

        const part2Res = await client.openStream({
          headers: buildSnapshotDownloadHeaders({
            expectedEpoch: meta.catalogEpoch,
            expectedSha256: meta.sha256,
            range: { start: splitAt },
          }),
          method: 'GET',
          path: HOST_API_PATHS.snapshotDownload,
        });
        expect(part2Res.status).toBe(206);
        const part2Bytes = await readAllBytes(part2Res.body);
        part2Res.close();

        const fullSnapshot = Buffer.concat([part1Bytes, part2Bytes]);
        expect(createHash('sha256').update(fullSnapshot).digest('hex')).toBe(meta.sha256);

        const badMatchRes = await client.openStream({
          headers: buildSnapshotDownloadHeaders({
            expectedEpoch: meta.catalogEpoch,
            expectedSha256: '0000000000000000',
            range: { start: 0 },
          }),
          method: 'GET',
          path: HOST_API_PATHS.snapshotDownload,
        });
        expect(badMatchRes.status).toBe(412);
        badMatchRes.close();

        const badRangeRes = await client.openStream({
          headers: { range: `bytes=${meta.compressedBytes + 100}-` },
          method: 'GET',
          path: HOST_API_PATHS.snapshotDownload,
        });
        expect(badRangeRes.status).toBe(416);
        badRangeRes.close();

        const downloadedZst = path.join(clientDir, 'downloaded.db.zst');
        const restoredCatalog = path.join(clientDir, 'client-catalog.db');
        await writeFile(downloadedZst, fullSnapshot);
        const restored = await restoreSnapshot({
          expectedEpoch: meta.catalogEpoch,
          snapshotFile: downloadedZst,
          targetFile: restoredCatalog,
        });
        expect(restored.kind).toBe('restored');
        expect(inspectIndexFile(restoredCatalog).meta?.epoch).toBe(meta.catalogEpoch);

        // Subscribe to live NDJSON events, add gamma.png, and verify catalog-changed + paged feed.
        const eventsController = new AbortController();
        const eventStream = await client.subscribeEvents({
          path: HOST_API_PATHS.events,
          schema: HostEventSchema,
          signal: eventsController.signal,
        });
        const catalogChanged =
          Promise.withResolvers<Extract<HostEvent, { kind: 'catalog-changed' }>>();
        const baselineChangeNumber = meta.changeNumber;

        const consumeEvents = (async () => {
          try {
            for await (const event of eventStream) {
              if (
                event.kind === 'catalog-changed' &&
                event.latestChangeNumber > baselineChangeNumber
              ) {
                catalogChanged.resolve(event);
              }
            }
          } catch {
            // Expected when aborting the stream after receiving the event.
          }
        })();

        writeFileSync(path.join(albumDir, 'gamma.png'), makeSolidPng(400, 300, [50, 180, 100]));
        runtime.library.forget(['2026']);
        await runtime.library.readFolder('2026');
        await runtime.library.catalog.committed();
        await runtime.detailsPass.whenIdle();
        await runtime.library.catalog.committed();

        const changeEvent = await Promise.race([
          catalogChanged.promise,
          new Promise<never>((_resolve, reject) => {
            setTimeout(() => {
              reject(new Error('Timed out waiting for catalog-changed event.'));
            }, 5000);
          }),
        ]);
        expect(changeEvent.catalogEpoch).toBe(meta.catalogEpoch);
        expect(changeEvent.latestChangeNumber).toBeGreaterThan(baselineChangeNumber);
        eventsController.abort();
        await consumeEvents;

        const seenEntries: string[] = [];
        let cursor: CatalogCatchUpCursor | undefined;
        let upToChangeNumber: number | undefined;
        for (let pageCount = 0; pageCount < 20; pageCount += 1) {
          const pageRes = await client.requestJson({
            body: {
              catalogEpoch: meta.catalogEpoch,
              ...(cursor ? { cursor } : {}),
              limit: 2,
              sinceChangeNumber: baselineChangeNumber,
              ...(upToChangeNumber === undefined ? {} : { upToChangeNumber }),
            },
            method: 'POST',
            path: HOST_API_PATHS.catalogChanges,
            schema: CatalogChangesResponseSchema,
          });
          expect(pageRes.body.requiresSnapshot).toBe(false);
          for (const entry of pageRes.body.entries) {
            seenEntries.push(entry.name);
          }
          upToChangeNumber = pageRes.body.toChangeNumber;
          if (!pageRes.body.hasMore) {
            break;
          }
          cursor = pageRes.body.nextCursor ?? undefined;
        }
        expect(seenEntries).toContain('gamma.png');

        const wrongEpochRes = await client.requestJson({
          body: { catalogEpoch: 'wrong-epoch', sinceChangeNumber: 0 },
          method: 'POST',
          path: HOST_API_PATHS.catalogChanges,
          schema: CatalogChangesResponseSchema,
        });
        expect(wrongEpochRes.body.requiresSnapshot).toBe(true);
        expect(wrongEpochRes.body.requiresSnapshotReason).toBe('epochChanged');
      } finally {
        await client.close();
      }
    } finally {
      await host.close();
    }
  });
});
