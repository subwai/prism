import { pairAndConfigureLibrary } from '#__tests__/test-media';
import { startPrismHost } from '#index';
import { MEDIA } from '#notes/__tests__/primary-library';
import { identityOf, makeNote, type TestDevice } from '#notes/__tests__/test-notes';
import { signOwnersFirstRecord } from '#operations/__tests__/test-operations';
import { cleanupTempDirs, makeTrackedTempDir } from '#server/__tests__/helpers';
import {
  type ByteSlice,
  HOST_MANAGEMENT_PATHS,
  type Http2SyncClient,
  NOTE_API_PATHS,
  OPERATION_API_PATHS,
  OperationPageResponseSchema,
  readOperation,
  SendNotesResponseSchema,
} from '@prism/sync';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';

const tempDirs: string[] = [];

afterEach(() => {
  cleanupTempDirs(tempDirs);
});

const HOST_OPTIONS = {
  announce: false,
  heartbeatIntervalMs: 0,
  host: '127.0.0.1',
  inProcessCatalog: true,
  port: 0,
  snapshotIntervalMs: 0,
} as const;

/** Reads an entire response stream into one Buffer. */
async function readAll(stream: AsyncIterable<Buffer | Uint8Array>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/** `original` with the bytes of `ranges` replaced by `body`, which holds them one after another. */
function writeRanges(
  original: Buffer,
  { body, ranges, sizeBytes }: { body: Buffer; ranges: readonly ByteSlice[]; sizeBytes: number },
): Buffer {
  const next = Buffer.alloc(sizeBytes);
  original.copy(next, 0, 0, Math.min(original.length, next.length));
  let cursor = 0;
  for (const range of ranges) {
    body.copy(next, range.offset, cursor, cursor + range.length);
    cursor += range.length;
  }
  expect(cursor).toBe(body.length);
  return next;
}

/** Polls until the operation log holds at least `count` entries. */
async function waitForOperations(client: Http2SyncClient, count: number): Promise<string[]> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    // oxlint-disable-next-line no-await-in-loop -- waiting for the notes to be applied
    const { body } = await client.requestJson({
      body: { afterSequence: 0 },
      method: 'POST',
      path: OPERATION_API_PATHS.operations,
      schema: OperationPageResponseSchema,
    });
    if (body.kind === 'entries' && body.entries.length >= count) {
      return body.entries;
    }
    // oxlint-disable-next-line no-await-in-loop
    await sleep(50);
  }
  throw new Error(`Expected ${count} logged operations before timeout.`);
}

describe('the bytes of files, for mirrors', () => {
  it('logs the byte ranges ratings wrote, and sends those bytes', { timeout: 30_000 }, async () => {
    const dataDir = makeTrackedTempDir(tempDirs, 'prism-op-bytes-data-');
    const libraryRoot = makeTrackedTempDir(tempDirs, 'prism-op-bytes-photos-');
    await mkdir(path.join(libraryRoot, 'Trips'));
    await writeFile(path.join(libraryRoot, 'Trips/beach.jpg'), MEDIA.photo);
    await copyFile(MEDIA.clip, path.join(libraryRoot, 'Trips/clip.mp4'));

    const host = await startPrismHost({ ...HOST_OPTIONS, dataDir });
    const { client, ownerIdentity } = await pairAndConfigureLibrary(host, libraryRoot, 'owner-mac');
    try {
      const record = signOwnersFirstRecord({
        hostKey: host.identity.spkiFingerprint,
        libraryId: host.library?.libraryId ?? '',
        owner: { deviceId: 'owner-mac', identity: ownerIdentity },
      });
      await client.requestJson({
        body: { record },
        method: 'POST',
        path: HOST_MANAGEMENT_PATHS.libraryPrimary,
      });
      await host.library?.waitUntilReady();

      const owner: TestDevice = {
        deviceId: 'owner-mac',
        identity: ownerIdentity,
        nextSequence: 1,
      };
      const jpegBeforeRate = await readFile(path.join(libraryRoot, 'Trips/beach.jpg'));
      const videoBeforeRate = await readFile(path.join(libraryRoot, 'Trips/clip.mp4'));

      // `MEDIA.photo` carries XMP padding, so rating it writes only a few of its bytes.
      await client.requestJson({
        body: {
          notes: [
            makeNote(owner, {
              file: await identityOf(libraryRoot, 'Trips/beach.jpg'),
              kind: 'rate-file',
              rating: 5,
            }),
            makeNote(owner, {
              file: await identityOf(libraryRoot, 'Trips/clip.mp4'),
              kind: 'rate-file',
              rating: 4,
            }),
          ],
        },
        method: 'POST',
        path: NOTE_API_PATHS.notes,
        schema: SendNotesResponseSchema,
      });
      await host.library?.primary?.notes.whenIdle();

      const rawEntries = await waitForOperations(client, 2);
      const entries = rawEntries.map((text) => {
        const parsed = readOperation(text);
        if (parsed.kind !== 'valid') {
          throw new Error(`Invalid logged operation: ${parsed.kind}`);
        }
        return parsed.entry;
      });

      const [jpegInPlace, videoInPlace] = entries;
      expect(jpegInPlace?.change.kind).toBe('change-file');
      expect(videoInPlace?.change.kind).toBe('change-file');
      if (
        jpegInPlace?.change.kind !== 'change-file' ||
        videoInPlace?.change.kind !== 'change-file'
      ) {
        return;
      }

      const jpegRanges = jpegInPlace.change.changedRanges;
      const videoRanges = videoInPlace.change.changedRanges;
      expect(jpegRanges).not.toBeNull();
      expect(videoRanges).not.toBeNull();
      if (!jpegRanges || !videoRanges) {
        return;
      }

      // The photo's changed bytes, written onto the photo as it was, give the photo as it is.
      const jpegStream = await client.openStream({
        body: JSON.stringify({
          expectedModifiedTimeMs: jpegInPlace.change.after.modifiedTimeMs,
          expectedSizeBytes: jpegInPlace.change.after.sizeBytes,
          path: 'Trips/beach.jpg',
          ranges: jpegRanges,
        }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
        path: OPERATION_API_PATHS.fileBytes,
      });
      expect(jpegStream.status).toBe(200);
      const reconstructedJpeg = writeRanges(jpegBeforeRate, {
        body: await readAll(jpegStream.body),
        ranges: jpegRanges,
        sizeBytes: jpegInPlace.change.after.sizeBytes,
      });
      const actualJpeg = await readFile(path.join(libraryRoot, 'Trips/beach.jpg'));
      expect(reconstructedJpeg.equals(actualJpeg)).toBe(true);

      // The same for the video.
      const videoStream = await client.openStream({
        body: JSON.stringify({
          expectedSizeBytes: videoInPlace.change.after.sizeBytes,
          path: 'Trips/clip.mp4',
          ranges: videoRanges,
        }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
        path: OPERATION_API_PATHS.fileBytes,
      });
      expect(videoStream.status).toBe(200);
      const reconstructedVideo = writeRanges(videoBeforeRate, {
        body: await readAll(videoStream.body),
        ranges: videoRanges,
        sizeBytes: videoInPlace.change.after.sizeBytes,
      });
      const actualVideo = await readFile(path.join(libraryRoot, 'Trips/clip.mp4'));
      expect(reconstructedVideo.equals(actualVideo)).toBe(true);

      // Precondition mismatch (412), out-of-bounds range (416), and missing file (404).
      const stale = await client.openStream({
        body: JSON.stringify({
          expectedSizeBytes: 1,
          path: 'Trips/beach.jpg',
          ranges: [{ length: 1, offset: 0 }],
        }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
        path: OPERATION_API_PATHS.fileBytes,
      });
      expect(stale.status).toBe(412);
      stale.close();

      const pastEnd = await client.openStream({
        body: JSON.stringify({
          path: 'Trips/beach.jpg',
          ranges: [{ length: 10, offset: jpegInPlace.change.after.sizeBytes }],
        }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
        path: OPERATION_API_PATHS.fileBytes,
      });
      expect(pastEnd.status).toBe(416);
      pastEnd.close();

      const missing = await client.openStream({
        body: JSON.stringify({
          path: 'Trips/missing.jpg',
          ranges: [{ length: 1, offset: 0 }],
        }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
        path: OPERATION_API_PATHS.fileBytes,
      });
      expect(missing.status).toBe(404);
      missing.close();
    } finally {
      await client.close();
      await host.close();
    }
  });
});
