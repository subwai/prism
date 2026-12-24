import { pairAndConfigureLibrary, readAllBytes } from '#__tests__/test-media';
import { closeHostDatabase, HOST_DB_FILE_NAME, openHostDatabase } from '#database/open';
import { startPrismHost } from '#index';
import { expectSameBytes, hashOfBytes, makeBytes } from '#notes/uploads/__tests__/upload-temp';
import { updateHostRole } from '#repositories/host-identity';
import {
  cleanupTempDirs,
  makeTrackedTempDir,
  pairClientOverHttp2,
} from '#server/__tests__/helpers';
import {
  buildUploadPath,
  generateDeviceIdentity,
  HOST_MANAGEMENT_PATHS,
  Http2SyncClient,
  OpenPairingWindowResponseSchema,
  PRISM_HEADERS,
  type UploadName,
} from '@prism/sync';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { PassThrough, type Readable } from 'node:stream';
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

/** Sends `body` as the bytes of `upload` from `offset`, and reads the host's answer. */
async function sendUploadBytes(
  client: Http2SyncClient,
  upload: UploadName,
  request: { offset: number; body: Buffer | Readable },
): Promise<{ status: number; answer: unknown }> {
  const response = await client.openStream({
    body: request.body,
    headers: { [PRISM_HEADERS.uploadOffset]: String(request.offset) },
    method: 'POST',
    path: buildUploadPath(upload),
  });
  try {
    const text = (await readAllBytes(response.body)).toString('utf8');
    return { answer: JSON.parse(text) as unknown, status: response.status };
  } finally {
    response.close();
  }
}

/** Waits until the staging folder's partial upload holds `byteCount` bytes. */
async function waitForStagedBytes(folder: string, byteCount: number): Promise<void> {
  await expect
    .poll(async () => {
      const names = await readdir(folder).catch(() => []);
      const sizes = await Promise.all(
        names.map(async (name) => (await stat(path.join(folder, name))).size),
      );
      return Math.max(0, ...sizes);
    })
    .toBe(byteCount);
}

/** Asks how much of `upload` the host holds. */
async function readUploadState(client: Http2SyncClient, upload: UploadName) {
  const response = await client.requestJson({ method: 'GET', path: buildUploadPath(upload) });
  return response.body;
}

/** Makes the host at `dataDir`, which must be stopped, the library's primary. */
function makePrimary(dataDir: string): void {
  const db = openHostDatabase(path.join(dataDir, HOST_DB_FILE_NAME));
  try {
    updateHostRole(db, 'primary');
  } finally {
    closeHostDatabase(db);
  }
}

describe('upload routes', () => {
  // Starts a host twice, so it takes longer than most.
  it(
    'take uploads only on a primary, only from members, and resume a cut-off upload',
    { timeout: 30_000 },
    async () => {
      const dataDir = makeTrackedTempDir(tempDirs, 'prism-host-upload-data-');
      const libraryRoot = makeTrackedTempDir(tempDirs, 'prism-host-upload-photos-');
      const bytes = makeBytes(3 * 1024 * 1024);
      const upload = { contentHash: hashOfBytes(bytes), sizeBytes: bytes.byteLength };

      // A read-only host writes nothing into its library, so it takes no uploads.
      const readOnlyHost = await startPrismHost({ ...HOST_OPTIONS, dataDir });
      const { client: firstClient, ownerIdentity } = await pairAndConfigureLibrary(
        readOnlyHost,
        libraryRoot,
        'owner-upload-1',
      );
      try {
        expect(
          await sendUploadBytes(firstClient, upload, { body: bytes, offset: 0 }),
        ).toMatchObject({ status: 409 });
      } finally {
        await firstClient.close();
        await readOnlyHost.close();
      }

      makePrimary(dataDir);
      const host = await startPrismHost({ ...HOST_OPTIONS, dataDir });
      const pinned = {
        expectedHostFingerprint: host.identity.spkiFingerprint,
        kind: 'pinned',
      } as const;
      const owner = await Http2SyncClient.connect({
        clientIdentity: ownerIdentity,
        mode: pinned,
        origin: host.origin,
      });
      const viewerIdentity = generateDeviceIdentity({ commonName: 'Guest iPad' });
      try {
        await host.library?.waitUntilReady();
        const viewerWindow = await owner.requestJson({
          body: { role: 'viewer' },
          method: 'POST',
          path: HOST_MANAGEMENT_PATHS.pairingWindow,
          schema: OpenPairingWindowResponseSchema,
        });
        await pairClientOverHttp2({
          clientIdentity: viewerIdentity,
          code: viewerWindow.body.code,
          deviceId: 'viewer-upload-1',
          deviceName: 'Guest iPad',
          origin: host.origin,
        });
        const viewer = await Http2SyncClient.connect({
          clientIdentity: viewerIdentity,
          mode: pinned,
          origin: host.origin,
        });
        try {
          expect(await sendUploadBytes(viewer, upload, { body: bytes, offset: 0 })).toMatchObject({
            status: 403,
          });
        } finally {
          await viewer.close();
        }

        // The connection drops after a third of the file has reached the host's disk.
        const body = new PassThrough();
        const cut = new AbortController();
        const cutUpload = owner.openStream({
          body,
          headers: { [PRISM_HEADERS.uploadOffset]: '0' },
          method: 'POST',
          path: buildUploadPath(upload),
          signal: cut.signal,
        });
        body.write(bytes.subarray(0, 1024 * 1024));
        await waitForStagedBytes(host.library?.primary?.uploads.staging.folder ?? '', 1024 * 1024);
        cut.abort();
        await expect(cutUpload).rejects.toThrow();
        const afterCut = await readUploadState(owner, upload);
        expect(afterCut).toMatchObject({ kind: 'receiving' });
        const { receivedBytes } = afterCut as { receivedBytes: number };
        expect(receivedBytes).toBe(1024 * 1024);

        // Sending from the start again is turned away with where to carry on from.
        expect(await sendUploadBytes(owner, upload, { body: bytes, offset: 0 })).toEqual({
          answer: { kind: 'wrong-offset', receivedBytes },
          status: 200,
        });
        expect(
          await sendUploadBytes(owner, upload, {
            body: bytes.subarray(receivedBytes),
            offset: receivedBytes,
          }),
        ).toEqual({ answer: { kind: 'verified' }, status: 200 });
        const staged = await host.library?.primary?.uploads.staging.verifiedFile(upload);
        expectSameBytes(staged ? await readFile(staged.file) : null, bytes);
      } finally {
        await owner.close();
        await host.close();
      }
    },
  );
});
