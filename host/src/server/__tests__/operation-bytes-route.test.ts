import { pairAndConfigureLibrary } from '#__tests__/test-media';
import { HOST_MANAGEMENT_PATHS, startPrismHost } from '#index';
import { MEDIA } from '#notes/__tests__/primary-library';
import { identityOf, makeNote, type TestDevice } from '#notes/__tests__/test-notes';
import { signFirstPrimaryRecord } from '#operations/__tests__/test-operations';
import { cleanupTempDirs, makeTrackedTempDir } from '#server/__tests__/helpers';
import {
  BlockHasher,
  type FilePatch,
  type Http2SyncClient,
  NOTE_API_PATHS,
  OPERATION_API_PATHS,
  OperationPageResponseSchema,
  readOperation,
  SendNotesResponseSchema,
} from '@prism/sync';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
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

/** Applies a `FilePatch` and its concatenated body bytes onto `original`. */
function applyPatchToBuffer(original: Buffer, patch: FilePatch, body: Buffer): Buffer {
  const next = Buffer.alloc(patch.sizeAfterBytes);
  original.copy(next, 0, 0, Math.min(original.length, next.length));
  let cursor = 0;
  for (const range of patch.ranges) {
    body.copy(next, range.offset, cursor, cursor + range.length);
    cursor += range.length;
  }
  expect(cursor).toBe(body.length);
  return next;
}

function hashOf(bytes: Buffer): string {
  const hasher = new BlockHasher();
  hasher.update(bytes);
  return hasher.finish().contentHash;
}

/** Polls until the operation log holds at least `count` entries. */
async function waitForOperations(client: Http2SyncClient, count: number): Promise<string[]> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    // oxlint-disable-next-line no-await-in-loop -- polling the background operation logger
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

describe('mirror byte-serving route and exact patches', () => {
  it(
    'logs exact patches for in-place JPEG and video edits and streams their bytes accurately',
    { timeout: 30_000 },
    async () => {
      const dataDir = makeTrackedTempDir(tempDirs, 'prism-op-bytes-data-');
      const libraryRoot = makeTrackedTempDir(tempDirs, 'prism-op-bytes-photos-');
      await mkdir(path.join(libraryRoot, 'Trips'));
      await copyFile(MEDIA.photo, path.join(libraryRoot, 'Trips/beach.jpg'));
      await copyFile(MEDIA.clip, path.join(libraryRoot, 'Trips/clip.mp4'));

      const host = await startPrismHost({ ...HOST_OPTIONS, dataDir });
      const { client, ownerIdentity } = await pairAndConfigureLibrary(
        host,
        libraryRoot,
        'owner-mac',
      );
      try {
        const record = signFirstPrimaryRecord({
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
        // First JPEG rating adds XMP (whole rewrite); second rating writes in place with exact patch.
        await client.requestJson({
          body: {
            notes: [
              makeNote(owner, {
                file: await identityOf(libraryRoot, 'Trips/beach.jpg'),
                kind: 'rate-file',
                rating: 3,
              }),
            ],
          },
          method: 'POST',
          path: NOTE_API_PATHS.notes,
          schema: SendNotesResponseSchema,
        });
        await host.library?.primary?.notes.applier.whenIdle();

        const jpegBeforeSecondRate = await readFile(path.join(libraryRoot, 'Trips/beach.jpg'));
        const videoBeforeKeyword = await readFile(path.join(libraryRoot, 'Trips/clip.mp4'));

        await client.requestJson({
          body: {
            notes: [
              makeNote(owner, {
                file: await identityOf(libraryRoot, 'Trips/beach.jpg'),
                kind: 'rate-file',
                rating: 5,
              }),
              makeNote(owner, {
                action: 'add',
                file: await identityOf(libraryRoot, 'Trips/clip.mp4'),
                keyword: 'Ocean',
                kind: 'change-keyword',
              }),
            ],
          },
          method: 'POST',
          path: NOTE_API_PATHS.notes,
          schema: SendNotesResponseSchema,
        });
        await host.library?.primary?.notes.applier.whenIdle();

        const rawEntries = await waitForOperations(client, 3);
        const entries = rawEntries.map((text) => {
          const parsed = readOperation(text);
          if (parsed.kind !== 'valid') {
            throw new Error(`Invalid logged operation: ${parsed.kind}`);
          }
          return parsed.entry;
        });

        const [, jpegInPlace, videoKeyword] = entries;
        expect(jpegInPlace?.change.kind).toBe('change-file');
        expect(videoKeyword?.change.kind).toBe('change-file');
        if (
          jpegInPlace?.change.kind !== 'change-file' ||
          videoKeyword?.change.kind !== 'change-file'
        ) {
          return;
        }

        // Both edits carry exact patches that are far smaller than their files.
        const jpegPatch = jpegInPlace.change.patch;
        const videoPatch = videoKeyword.change.patch;
        expect(jpegPatch).not.toBeNull();
        expect(videoPatch).not.toBeNull();
        if (!jpegPatch || !videoPatch) {
          return;
        }

        // Fetch the JPEG patch bytes and apply them onto the pre-edit copy.
        const jpegStream = await client.openStream({
          body: JSON.stringify({
            expectedModifiedTimeMs: jpegInPlace.change.after.modifiedTimeMs,
            expectedSizeBytes: jpegInPlace.change.after.sizeBytes,
            path: 'Trips/beach.jpg',
            ranges: jpegPatch.ranges.map(({ length, offset }) => ({ length, offset })),
          }),
          headers: { 'content-type': 'application/json' },
          method: 'POST',
          path: OPERATION_API_PATHS.fileBytes,
        });
        expect(jpegStream.status).toBe(200);
        const jpegPatchBody = await readAll(jpegStream.body);
        const reconstructedJpeg = applyPatchToBuffer(
          jpegBeforeSecondRate,
          jpegPatch,
          jpegPatchBody,
        );
        expect(hashOf(reconstructedJpeg)).toBe(jpegInPlace.change.after.contentHash);
        const actualJpeg = await readFile(path.join(libraryRoot, 'Trips/beach.jpg'));
        expect(reconstructedJpeg.equals(actualJpeg)).toBe(true);

        // Fetch the video patch bytes and apply them onto the pre-edit video copy.
        const videoStream = await client.openStream({
          body: JSON.stringify({
            expectedSizeBytes: videoKeyword.change.after.sizeBytes,
            path: 'Trips/clip.mp4',
            ranges: videoPatch.ranges.map(({ length, offset }) => ({ length, offset })),
          }),
          headers: { 'content-type': 'application/json' },
          method: 'POST',
          path: OPERATION_API_PATHS.fileBytes,
        });
        expect(videoStream.status).toBe(200);
        const videoPatchBody = await readAll(videoStream.body);
        const reconstructedVideo = applyPatchToBuffer(
          videoBeforeKeyword,
          videoPatch,
          videoPatchBody,
        );
        expect(hashOf(reconstructedVideo)).toBe(videoKeyword.change.after.contentHash);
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
    },
  );
});
