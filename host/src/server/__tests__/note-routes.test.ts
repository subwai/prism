import { pairAndConfigureLibrary } from '#__tests__/test-media';
import { closeHostDatabase, HOST_DB_FILE_NAME, openHostDatabase } from '#database/open';
import { HOST_MANAGEMENT_PATHS, OpenPairingWindowResponseSchema, startPrismHost } from '#index';
import { makeNote, type TestDevice } from '#notes/__tests__/test-notes';
import { updateHostRole } from '#repositories/host-identity';
import {
  cleanupTempDirs,
  makeTrackedTempDir,
  pairClientOverHttp2,
} from '#server/__tests__/helpers';
import {
  generateDeviceIdentity,
  HOST_API_PATHS,
  HostCapabilitiesSchema,
  Http2SyncClient,
  NOTE_API_PATHS,
  NOTE_FORMAT_VERSION,
  NoteResultsResponseSchema,
  NotesForOwnerResponseSchema,
  SendNotesResponseSchema,
} from '@prism/sync';
import { stat, writeFile } from 'node:fs/promises';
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

/** Makes the host at `dataDir`, which must be stopped, the library's primary. */
function makePrimary(dataDir: string): void {
  const db = openHostDatabase(path.join(dataDir, HOST_DB_FILE_NAME));
  try {
    updateHostRole(db, 'primary');
  } finally {
    closeHostDatabase(db);
  }
}

describe('note routes', () => {
  it(
    'take notes only on a primary and not from a viewer, and answer with results',
    { timeout: 30_000 },
    async () => {
      const dataDir = makeTrackedTempDir(tempDirs, 'prism-host-notes-data-');
      const libraryRoot = makeTrackedTempDir(tempDirs, 'prism-host-notes-photos-');
      await writeFile(path.join(libraryRoot, 'a.bin'), Buffer.alloc(64, 1));

      const readOnlyHost = await startPrismHost({ ...HOST_OPTIONS, dataDir });
      const { client: first, ownerIdentity } = await pairAndConfigureLibrary(
        readOnlyHost,
        libraryRoot,
        'owner-mac',
      );
      const owner: TestDevice = { deviceId: 'owner-mac', identity: ownerIdentity, nextSequence: 1 };
      const stats = await stat(path.join(libraryRoot, 'a.bin'));
      const rename = makeNote(owner, {
        file: {
          afterOwnNote: null,
          contentFingerprint: null,
          fileIdHint: null,
          modifiedTimeMs: stats.mtimeMs,
          path: 'a.bin',
          sizeBytes: stats.size,
        },
        kind: 'rename-file',
        newName: 'b.bin',
      });
      try {
        // A read-only host writes nothing into its library, so it takes no notes.
        await expect(
          first.requestJson({
            body: { notes: [rename] },
            method: 'POST',
            path: NOTE_API_PATHS.notes,
          }),
        ).rejects.toMatchObject({ status: 409 });
      } finally {
        await first.close();
        await readOnlyHost.close();
      }

      makePrimary(dataDir);
      const host = await startPrismHost({ ...HOST_OPTIONS, dataDir });
      const pinned = {
        expectedHostFingerprint: host.identity.spkiFingerprint,
        kind: 'pinned',
      } as const;
      const client = await Http2SyncClient.connect({
        clientIdentity: ownerIdentity,
        mode: pinned,
        origin: host.origin,
      });
      try {
        await host.library?.waitUntilReady();
        // A primary names the note formats it reads, so clients know they may send it notes.
        const { body: capabilities } = await client.requestJson({
          method: 'GET',
          path: HOST_API_PATHS.capabilities,
          schema: HostCapabilitiesSchema,
        });
        expect(capabilities).toMatchObject({
          hostRole: 'primary',
          noteFormats: [NOTE_FORMAT_VERSION],
        });
        const viewerIdentity = generateDeviceIdentity({ commonName: 'Guest iPad' });
        const window = await client.requestJson({
          body: { role: 'viewer' },
          method: 'POST',
          path: HOST_MANAGEMENT_PATHS.pairingWindow,
          schema: OpenPairingWindowResponseSchema,
        });
        await pairClientOverHttp2({
          clientIdentity: viewerIdentity,
          code: window.body.code,
          deviceId: 'guest-ipad',
          deviceName: 'Guest iPad',
          origin: host.origin,
        });
        const viewer = await Http2SyncClient.connect({
          clientIdentity: viewerIdentity,
          mode: pinned,
          origin: host.origin,
        });
        try {
          const viewerDevice: TestDevice = {
            deviceId: 'guest-ipad',
            identity: viewerIdentity,
            nextSequence: 1,
          };
          const viewerNote = makeNote(viewerDevice, {
            folder: { fileIdHint: null, path: 'Trips' },
            kind: 'rate-folder',
            rating: 1,
          });
          await expect(
            viewer.requestJson({
              body: { notes: [viewerNote] },
              method: 'POST',
              path: NOTE_API_PATHS.notes,
            }),
          ).rejects.toMatchObject({ status: 403 });
          await expect(
            viewer.requestJson({ method: 'GET', path: NOTE_API_PATHS.notesForOwner }),
          ).rejects.toMatchObject({ status: 403 });
        } finally {
          await viewer.close();
        }

        const sent = await client.requestJson({
          body: { notes: [rename] },
          method: 'POST',
          path: NOTE_API_PATHS.notes,
          schema: SendNotesResponseSchema,
        });
        expect(sent.body.receipts).toEqual([
          { kind: 'kept', opId: expect.any(String), sequence: 1 },
        ]);

        await host.library?.primary?.notes.applier.whenIdle();
        const answer = await client.requestJson({
          body: { afterSequence: 0 },
          method: 'POST',
          path: NOTE_API_PATHS.notesResults,
          schema: NoteResultsResponseSchema,
        });
        expect(answer.body).toEqual({
          results: [
            {
              change: { changeNumber: expect.any(Number), epoch: host.library?.catalogEpoch },
              opId: expect.any(String),
              outcome: { kind: 'applied' },
              sequence: 1,
            },
          ],
          waiting: { kind: 'nothing-waiting' },
        });
        expect((await stat(path.join(libraryRoot, 'b.bin'))).size).toBe(64);

        // Asking for the results after 1 says the device has the first, which the host forgets.
        const later = await client.requestJson({
          body: { afterSequence: 1 },
          method: 'POST',
          path: NOTE_API_PATHS.notesResults,
          schema: NoteResultsResponseSchema,
        });
        expect(later.body.results).toEqual([]);
        const again = await client.requestJson({
          body: { afterSequence: 0 },
          method: 'POST',
          path: NOTE_API_PATHS.notesResults,
          schema: NoteResultsResponseSchema,
        });
        expect(again.body.results).toEqual([]);

        const forOwner = await client.requestJson({
          method: 'GET',
          path: NOTE_API_PATHS.notesForOwner,
          schema: NotesForOwnerResponseSchema,
        });
        expect(forOwner.body).toEqual({
          failedDevices: [],
          questions: [],
          writing: { kind: 'writing' },
        });
      } finally {
        await client.close();
        await host.close();
      }
    },
  );
});
