import {
  makeSolidPng,
  pairAndConfigureLibrary,
  requireEntryAndKey,
  requirePresent,
} from '#__tests__/test-media';
import { HOST_MANAGEMENT_PATHS, OpenPairingWindowResponseSchema, startPrismHost } from '#index';
import {
  cleanupTempDirs,
  makeTrackedTempDir,
  pairClientOverHttp2,
} from '#server/__tests__/helpers';
import {
  generateDeviceIdentity,
  handOverCatalog,
  type HandOverPage,
  HandOverStateSchema,
  HOST_API_PATHS,
  Http2SyncClient,
  type PageToHandOver,
  SyncTransportError,
} from '@prism/sync';
import { mkdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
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

/** The camera the Mac's catalog says took each photo; the PNGs themselves name none. */
const CAMERA_ON_THE_MAC = 'Canon EOS R5';
/** Bytes standing in for the thumbnails the Mac kept, so the test can tell them apart. */
const THUMBNAIL_FROM_THE_MAC = Buffer.from('thumbnail kept on the Mac');

/** A photo written outside the library, as the Mac's catalog lists it, to move in later. */
interface PhotoToMoveIn {
  id: string;
  staged: string;
  file: PageToHandOver['files'][number];
}

/** Writes `id` outside the library, and the file a hand-over sends of it. */
function stagePhoto(stagingDir: string, id: string, keyDigit: string): PhotoToMoveIn {
  const staged = path.join(stagingDir, id.replaceAll('/', '-'));
  writeFileSync(staged, makeSolidPng(64, 48, [120, 80, 40]));
  const { mtimeMs, size } = statSync(staged);
  return {
    file: {
      details: JSON.stringify({ camera: CAMERA_ON_THE_MAC }),
      modifiedTimeMs: mtimeMs,
      path: id,
      sizeBytes: size,
      thumbnail: { bytes: THUMBNAIL_FROM_THE_MAC.toString('base64'), key: keyDigit.repeat(64) },
    },
    id,
    staged,
  };
}

/** Reads one file a page, as a Mac's catalog would read many. */
function pagesOf(photos: PhotoToMoveIn[]): (resumeFrom: string) => Promise<PageToHandOver> {
  return (resumeFrom) => {
    const index = resumeFrom === '' ? 0 : Number(resumeFrom);
    const photo = requirePresent(photos[index], `photo ${index}`);
    const next = index + 1;
    return Promise.resolve({
      files: [photo.file],
      isLast: next === photos.length,
      resumeFrom: String(next),
    });
  };
}

/** Pairs a viewer through the owner's `client`, and connects it. */
async function connectViewer(
  host: Awaited<ReturnType<typeof startPrismHost>>,
  owner: Http2SyncClient,
): Promise<Http2SyncClient> {
  const window = await owner.requestJson({
    body: { role: 'viewer' },
    method: 'POST',
    path: HOST_MANAGEMENT_PATHS.pairingWindow,
    schema: OpenPairingWindowResponseSchema,
  });
  const clientIdentity = generateDeviceIdentity({ commonName: 'Guest iPad' });
  await pairClientOverHttp2({
    clientIdentity,
    code: window.body.code,
    deviceId: 'viewer-hand-over-1',
    deviceName: 'Guest iPad',
    origin: host.origin,
  });
  return Http2SyncClient.connect({
    clientIdentity,
    mode: { expectedHostFingerprint: host.identity.spkiFingerprint, kind: 'pinned' },
    origin: host.origin,
  });
}

describe('hand-over routes', () => {
  it(
    'keep a Mac’s catalog in pages, carry on where one stopped, and adopt it as the files show up',
    { timeout: 30_000 },
    async () => {
      const dataDir = makeTrackedTempDir(tempDirs, 'prism-host-hand-over-data-');
      const libraryRoot = makeTrackedTempDir(tempDirs, 'prism-host-hand-over-photos-');
      const stagingDir = makeTrackedTempDir(tempDirs, 'prism-host-hand-over-staging-');
      const photos = [
        stagePhoto(stagingDir, '2026/alpha.png', 'a'),
        stagePhoto(stagingDir, '2026/beta.png', 'b'),
      ];
      const host = await startPrismHost({ ...HOST_OPTIONS, dataDir });
      const { client } = await pairAndConfigureLibrary(host, libraryRoot, 'owner-hand-over-1');
      const runtime = requirePresent(host.library, 'host.library');
      try {
        // Only an owner hands a catalog over.
        const viewer = await connectViewer(host, client);
        try {
          await expect(
            handOverCatalog({
              client: viewer,
              handOverId: 'from-a-viewer',
              readPage: pagesOf(photos),
            }),
          ).rejects.toMatchObject({ status: 403 });
        } finally {
          await viewer.close();
        }

        // A hand-over cut off after its first page carries on from the second.
        const readPage = pagesOf(photos);
        const cutOff = handOverCatalog({
          client,
          handOverId: 'hand-over-1',
          readPage: (resumeFrom) => {
            if (resumeFrom !== '') {
              return Promise.reject(new Error('The Mac went to sleep.'));
            }
            return readPage(resumeFrom);
          },
        });
        await expect(cutOff).rejects.toThrow('The Mac went to sleep.');
        const pagesRead: string[] = [];
        const end = await handOverCatalog({
          client,
          handOverId: 'hand-over-1',
          readPage: (resumeFrom) => {
            pagesRead.push(resumeFrom);
            return readPage(resumeFrom);
          },
        });
        expect(pagesRead).toEqual(['1']);
        expect(end).toEqual({ files: 1, kind: 'handed-over' });
        expect(runtime.packedStore.has('a'.repeat(64))).toBe(true);

        // The files show up as the host reads its folders, which adopts what the Mac read.
        mkdirSync(path.join(libraryRoot, '2026'));
        for (const photo of photos) {
          renameSync(photo.staged, path.join(libraryRoot, photo.id));
        }
        await runtime.library.readFolder('.');
        await runtime.library.readFolder('2026');
        await runtime.library.catalog.committed();
        await runtime.mediaPass.whenIdle();
        await runtime.library.catalog.committed();

        for (const photo of photos) {
          const entry = await runtime.library.catalog.call('entryAt', photo.id);
          expect(entry?.exif?.camera).toBe(CAMERA_ON_THE_MAC);
          const { thumbnailKey } = await requireEntryAndKey(runtime, photo.id);
          const thumbnail = await runtime.packedStore.get(thumbnailKey);
          expect(Buffer.from(requirePresent(thumbnail, 'thumbnail'))).toEqual(
            THUMBNAIL_FROM_THE_MAC,
          );
          expect(
            runtime.packedStore.has(requirePresent(photo.file.thumbnail, 'thumbnail').key),
          ).toBe(false);
        }

        // A page in a details format the host can't read is refused, and nothing of it kept.
        const unreadable: HandOverPage = {
          detailsFormat: 99,
          files: [],
          handOverId: 'hand-over-2',
          isLast: true,
          resumeFrom: '',
        };
        const refused = client.requestJson({
          body: unreadable,
          method: 'POST',
          path: HOST_API_PATHS.handOverPages,
          schema: HandOverStateSchema,
        });
        await expect(refused).rejects.toMatchObject({ status: 409 });
        await expect(refused).rejects.toBeInstanceOf(SyncTransportError);
        const state = await client.requestJson({
          method: 'GET',
          path: HOST_API_PATHS.handOver,
          schema: HandOverStateSchema,
        });
        expect(state.body).toMatchObject({ handOverId: 'hand-over-1', isFinished: true });
      } finally {
        await client.close();
        await host.close();
      }
    },
  );
});
