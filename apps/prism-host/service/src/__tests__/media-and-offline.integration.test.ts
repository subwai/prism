import {
  fetchThumbnailFrames,
  makeSolidPng,
  pairAndConfigureLibrary,
  readAllBytes,
  requireEntryAndKey,
  requirePresent,
} from '#__tests__/test-media';
import { startPrismHost } from '#index';
import { cleanupTempDirs, makeTrackedTempDir } from '#server/__tests__/helpers';
import {
  buildOriginalPath,
  buildOriginalRangeHeaders,
  buildPreviewPath,
  HOST_API_PATHS,
  HostStatusSchema,
} from '@prism/sync';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const tempDirs: string[] = [];

afterEach(() => {
  cleanupTempDirs(tempDirs);
});

describe('PrismHost thumbnails, previews, range originals, and offline volume identity guard', () => {
  it('streams packed thumbnails in screen order with cancellation, serves previews, and serves range originals', async () => {
    const dataDir = makeTrackedTempDir(tempDirs, 'prism-host-media-data-');
    const libraryRoot = makeTrackedTempDir(tempDirs, 'prism-host-media-photos-');
    const albumDir = path.join(libraryRoot, '2026');
    mkdirSync(albumDir, { recursive: true });
    writeFileSync(path.join(albumDir, 'alpha.png'), makeSolidPng(640, 480, [40, 120, 210]));
    writeFileSync(path.join(albumDir, 'beta.png'), makeSolidPng(320, 240, [210, 90, 60]));

    const host = await startPrismHost({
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
      const { client } = await pairAndConfigureLibrary(host, libraryRoot, 'owner-media-1');
      const runtime = requirePresent(host.library, 'host.library');

      try {
        const alpha = await requireEntryAndKey(runtime, '2026/alpha.png');
        const beta = await requireEntryAndKey(runtime, '2026/beta.png');
        // Made as a client first asks for it, and stored for the next time.
        expect(runtime.thumbnails.store.has(alpha.thumbnailKey)).toBe(false);
        await fetchThumbnailFrames(client, [
          { entry: alpha.entryNumber, priority: 'visible', thumbnailKey: alpha.thumbnailKey },
          { entry: beta.entryNumber, priority: 'nearby', thumbnailKey: beta.thumbnailKey },
        ]);
        expect(runtime.thumbnails.store.has(alpha.thumbnailKey)).toBe(true);

        const frames = await fetchThumbnailFrames(
          client,
          [
            { entry: alpha.entryNumber, priority: 'visible', thumbnailKey: alpha.thumbnailKey },
            { entry: beta.entryNumber, priority: 'nearby', thumbnailKey: beta.thumbnailKey },
            { entry: 999_999, priority: 'nearby', thumbnailKey: 'missing-key' },
          ],
          256 * 1024,
        );
        expect(frames).toHaveLength(3);
        const firstFrame = requirePresent(frames[0], 'first thumbnail frame');
        expect(firstFrame.header).toMatchObject({
          contentType: 'image/webp',
          entry: alpha.entryNumber,
          kind: 'thumbnail',
          thumbnailKey: alpha.thumbnailKey,
        });
        expect(Buffer.from(firstFrame.payload.subarray(0, 4)).toString('ascii')).toBe('RIFF');
        expect(Buffer.from(firstFrame.payload.subarray(8, 12)).toString('ascii')).toBe('WEBP');
        expect(frames[1]?.header).toMatchObject({ entry: beta.entryNumber, kind: 'thumbnail' });
        expect(frames[2]?.header).toMatchObject({ entry: 999_999, kind: 'missing' });

        // Aborting an in-flight thumbnail stream cancels cleanly on the server.
        const cancelController = new AbortController();
        const cancelBody = Buffer.from(
          JSON.stringify({
            items: [
              { entry: alpha.entryNumber, priority: 'visible', thumbnailKey: alpha.thumbnailKey },
            ],
          }),
          'utf8',
        );
        const cancelStreamRes = await client.openStream({
          body: cancelBody,
          headers: {
            'content-length': String(cancelBody.byteLength),
            'content-type': 'application/json; charset=utf-8',
          },
          method: 'POST',
          path: HOST_API_PATHS.thumbnailsStream,
          signal: cancelController.signal,
        });
        cancelController.abort();
        cancelStreamRes.close();

        // Screen-sized previews (JPEG + ETag 304).
        const previewRes = await client.openStream({
          method: 'GET',
          path: buildPreviewPath(alpha.entryNumber, { format: 'jpeg', maxDimensionPx: 320 }),
        });
        expect(previewRes.status).toBe(200);
        expect(previewRes.headers['content-type']).toBe('image/jpeg');
        const previewEtag = String(previewRes.headers.etag ?? '');
        const previewBytes = await readAllBytes(previewRes.body);
        previewRes.close();
        expect(previewBytes[0]).toBe(0xff);
        expect(previewBytes[1]).toBe(0xd8);

        const cached304 = await client.openStream({
          headers: { 'if-none-match': previewEtag },
          method: 'GET',
          path: buildPreviewPath(alpha.entryNumber, { format: 'jpeg', maxDimensionPx: 320 }),
        });
        expect(cached304.status).toBe(304);
        cached304.close();

        // Byte-range original streaming (206, 412 size mismatch, 416 out-of-bounds).
        const expectedOriginal = await readFile(path.join(albumDir, 'alpha.png'));
        const origRangeRes = await client.openStream({
          headers: buildOriginalRangeHeaders({
            expectedSize: expectedOriginal.byteLength,
            range: { end: 127, start: 16 },
          }),
          method: 'GET',
          path: buildOriginalPath(alpha.entryNumber),
        });
        expect(origRangeRes.status).toBe(206);
        expect(origRangeRes.headers['accept-ranges']).toBe('bytes');
        expect(origRangeRes.headers['content-type']).toBe('image/png');
        expect(origRangeRes.headers['content-range']).toBe(
          `bytes 16-127/${expectedOriginal.byteLength}`,
        );
        const origSlice = await readAllBytes(origRangeRes.body);
        origRangeRes.close();
        expect(origSlice.equals(expectedOriginal.subarray(16, 128))).toBe(true);

        const wrongSizeRes = await client.openStream({
          headers: buildOriginalRangeHeaders({
            expectedSize: expectedOriginal.byteLength + 1,
            range: { end: 31, start: 0 },
          }),
          method: 'GET',
          path: buildOriginalPath(alpha.entryNumber),
        });
        expect(wrongSizeRes.status).toBe(412);
        wrongSizeRes.close();

        const oobRangeRes = await client.openStream({
          headers: { range: `bytes=${expectedOriginal.byteLength + 50}-` },
          method: 'GET',
          path: buildOriginalPath(alpha.entryNumber),
        });
        expect(oobRangeRes.status).toBe(416);
        oobRangeRes.close();
      } finally {
        await client.close();
      }
    } finally {
      await host.close();
    }
  });

  it('pauses as offline without deleting catalog rows and returns 503 for originals on volume mismatch', async () => {
    const dataDir = makeTrackedTempDir(tempDirs, 'prism-host-offline-data-');
    const parentDir = makeTrackedTempDir(tempDirs, 'prism-host-offline-parent-');
    const libraryRoot = path.join(parentDir, 'Photos');
    const movedAside = path.join(parentDir, 'Photos-unmounted');

    mkdirSync(libraryRoot, { recursive: true });
    writeFileSync(path.join(libraryRoot, 'keep.png'), makeSolidPng(120, 90, [90, 140, 200]));

    const host = await startPrismHost({
      allowedBrowseRoots: [parentDir],
      announce: false,
      dataDir,
      heartbeatIntervalMs: 0,
      host: '127.0.0.1',
      inProcessCatalog: true,
      port: 0,
      snapshotIntervalMs: 0,
    });

    try {
      const { client } = await pairAndConfigureLibrary(host, libraryRoot, 'owner-offline-1');
      const runtime = requirePresent(host.library, 'host.library');

      try {
        const keep = await requireEntryAndKey(runtime, 'keep.png');
        await fetchThumbnailFrames(client, [
          { entry: keep.entryNumber, priority: 'visible', thumbnailKey: keep.thumbnailKey },
        ]);

        // Simulate an unmounted volume leaving behind an empty folder with a new root file ID.
        renameSync(libraryRoot, movedAside);
        mkdirSync(libraryRoot, { recursive: true });

        const offlineStatus = await client.requestJson({
          method: 'GET',
          path: HOST_API_PATHS.status,
          schema: HostStatusSchema,
        });
        expect(offlineStatus.body.libraryOnline).toBe(false);

        runtime.library.forget(['.']);
        let pausedReadSettled = false;
        const pausedRead = runtime.library.readFolder('.').finally(() => {
          pausedReadSettled = true;
        });
        await expect(
          runtime.library.describeChanges([{ id: 'keep.png', parentId: '.' }]),
        ).resolves.toEqual([]);
        expect(pausedReadSettled).toBe(false);
        expect(await runtime.library.catalog.call('entryAt', 'keep.png')).not.toBeNull();

        // Packed thumbnails still serve from host SSD while the volume is offline.
        const offlineFrames = await fetchThumbnailFrames(client, [
          { entry: keep.entryNumber, priority: 'visible', thumbnailKey: keep.thumbnailKey },
        ]);
        expect(offlineFrames[0]?.header).toMatchObject({
          entry: keep.entryNumber,
          kind: 'thumbnail',
        });

        // Original requests return 503 while the library volume is offline.
        const offlineOriginal = await client.openStream({
          method: 'GET',
          path: buildOriginalPath(keep.entryNumber),
        });
        expect(offlineOriginal.status).toBe(503);
        offlineOriginal.close();

        // Restoring the original folder restores its rootFileId and brings the host back online.
        rmSync(libraryRoot, { force: true, recursive: true });
        renameSync(movedAside, libraryRoot);

        const backOnlineStatus = await client.requestJson({
          method: 'GET',
          path: HOST_API_PATHS.status,
          schema: HostStatusSchema,
        });
        expect(backOnlineStatus.body.libraryOnline).toBe(true);
        await expect(pausedRead).resolves.toMatchObject({ error: null });

        const onlineOriginal = await client.openStream({
          method: 'GET',
          path: buildOriginalPath(keep.entryNumber),
        });
        expect(onlineOriginal.status).toBe(200);
        const bytes = await readAllBytes(onlineOriginal.body);
        onlineOriginal.close();
        expect(bytes.byteLength).toBeGreaterThan(0);
      } finally {
        await client.close();
      }
    } finally {
      await host.close();
    }
  });
});
