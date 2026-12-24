import type { HostLibraryRuntime } from '#library/host-library';
import { makeFakeNotesLibrary } from '#notes/__tests__/fake-notes-library';
import { makeNote, pairDevice } from '#notes/__tests__/test-notes';
import { HostNotes } from '#notes/host-notes';
import { updateHostRole } from '#repositories/host-identity';
import { createFakeRouteHarness } from '#server/__tests__/fake-route';
import { HOST_API_PATHS, NOTE_API_PATHS, NOTE_FORMAT_VERSION } from '@prism/sync';
import { describe, expect, it } from 'vitest';

describe('note routes', () => {
  it('take notes only on a primary and not from a viewer, and answer with results', async () => {
    const nowMs = 1_700_000_000_000;
    const library = makeFakeNotesLibrary();
    library.seedFile('a.bin', 64, 1000);

    let activeNotes: HostNotes | null = null;
    const harness = createFakeRouteHarness({
      getLibraryRuntime: () =>
        activeNotes
          ? ({
              catalogEpoch: 'epoch-1',
              migrations: [],
              primary: { notes: activeNotes },
              readCatalogMeta: () => Promise.resolve(null),
            } as unknown as HostLibraryRuntime)
          : null,
      nowMs: () => nowMs,
    });
    const notes = new HostNotes({
      db: harness.db,
      library,
      nowMs: () => nowMs,
      onChangesToLog: () => {
        // No-op in direct route unit test.
      },
    });

    try {
      const owner = pairDevice(harness.db, 'owner-mac', 'owner');
      const viewer = pairDevice(harness.db, 'guest-ipad', 'viewer');

      const rename = makeNote(
        owner,
        {
          file: {
            afterOwnNote: null,
            contentFingerprint: null,
            fileIdHint: null,
            modifiedTimeMs: 1000,
            path: 'a.bin',
            sizeBytes: 64,
          },
          kind: 'rename-file',
          newName: 'b.bin',
        },
        { counter: 0, wallTimeMs: nowMs },
      );

      // A read-only host writes nothing into its library, so it takes no notes.
      expect(
        await harness.call({
          body: { notes: [rename] },
          method: 'POST',
          path: NOTE_API_PATHS.notes,
          peerFingerprint: owner.identity.fingerprint,
        }),
      ).toMatchObject({ status: 409 });

      // Promote to primary and verify capabilities advertise note formats.
      updateHostRole(harness.db, 'primary');
      harness.context.refreshHostIdentity();
      activeNotes = notes;

      const capabilities = await harness.call({
        method: 'GET',
        path: HOST_API_PATHS.capabilities,
        peerFingerprint: owner.identity.fingerprint,
      });
      expect(capabilities).toMatchObject({
        body: { hostRole: 'primary', noteFormats: [NOTE_FORMAT_VERSION] },
        status: 200,
      });

      // Viewers cannot send notes or read owner questions.
      const viewerNote = makeNote(viewer, {
        folder: { fileIdHint: null, path: 'Trips' },
        kind: 'rate-folder',
        rating: 1,
      });
      expect(
        await harness.call({
          body: { notes: [viewerNote] },
          method: 'POST',
          path: NOTE_API_PATHS.notes,
          peerFingerprint: viewer.identity.fingerprint,
        }),
      ).toMatchObject({ status: 403 });
      expect(
        await harness.call({
          method: 'GET',
          path: NOTE_API_PATHS.notesForOwner,
          peerFingerprint: viewer.identity.fingerprint,
        }),
      ).toMatchObject({ status: 403 });

      // Owner sends note, applier applies it, and results acknowledge cleanly.
      const sent = await harness.call({
        body: { notes: [rename] },
        method: 'POST',
        path: NOTE_API_PATHS.notes,
        peerFingerprint: owner.identity.fingerprint,
      });
      expect(sent).toMatchObject({
        body: { receipts: [{ kind: 'kept', opId: expect.any(String), sequence: 1 }] },
        status: 200,
      });

      await notes.applier.whenIdle();
      expect(await library.look('b.bin')).toMatchObject({ kind: 'file', sizeBytes: 64 });

      const answer = await harness.call({
        body: { afterSequence: 0 },
        method: 'POST',
        path: NOTE_API_PATHS.notesResults,
        peerFingerprint: owner.identity.fingerprint,
      });
      expect(answer).toMatchObject({
        body: {
          results: [
            {
              change: { changeNumber: 1, epoch: 'epoch-1' },
              opId: expect.any(String),
              outcome: { kind: 'applied' },
              sequence: 1,
            },
          ],
          waiting: { kind: 'nothing-waiting' },
        },
        status: 200,
      });

      // Asking for results after 1 forgets sequence 1.
      const later = await harness.call({
        body: { afterSequence: 1 },
        method: 'POST',
        path: NOTE_API_PATHS.notesResults,
        peerFingerprint: owner.identity.fingerprint,
      });
      expect(later).toMatchObject({ body: { results: [] }, status: 200 });

      const again = await harness.call({
        body: { afterSequence: 0 },
        method: 'POST',
        path: NOTE_API_PATHS.notesResults,
        peerFingerprint: owner.identity.fingerprint,
      });
      expect(again).toMatchObject({ body: { results: [] }, status: 200 });

      const forOwner = await harness.call({
        method: 'GET',
        path: NOTE_API_PATHS.notesForOwner,
        peerFingerprint: owner.identity.fingerprint,
      });
      expect(forOwner).toMatchObject({
        body: { failedDevices: [], questions: [] },
        status: 200,
      });
    } finally {
      await notes.close();
      harness.close();
    }
  });
});
