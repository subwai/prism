import { createFakeControlHarness } from '#control/__tests__/fake-control';
import { HOST_CONTROL_PATHS } from '#control/types';
import { makeFakeNotesLibrary } from '#notes/__tests__/fake-notes-library';
import { makeNote, pairDevice, sendNotes } from '#notes/__tests__/test-notes';
import { HostNotes } from '#notes/host-notes';
import { describe, expect, test } from 'vitest';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('control library-role and owner-question routes', () => {
  test('makes the host the primary once after a library is chosen, and refuses mirror-only routes', async () => {
    let hasLibrary = false;
    let role: 'read-only' | 'primary' = 'read-only';
    const harness = createFakeControlHarness({
      makePrimary: () => {
        if (!hasLibrary) {
          return Promise.resolve({ kind: 'refused', reason: 'Choose a library first.' });
        }
        if (role === 'primary') {
          return Promise.resolve({ kind: 'refused', reason: 'Already primary.' });
        }
        role = 'primary';
        return Promise.resolve({ hostRole: 'primary', kind: 'ok' });
      },
    });
    try {
      expect(
        await harness.call({ method: 'POST', path: HOST_CONTROL_PATHS.libraryPrimary }),
      ).toMatchObject({ status: 409 });

      hasLibrary = true;
      expect(
        await harness.call({ method: 'POST', path: HOST_CONTROL_PATHS.libraryPrimary }),
      ).toMatchObject({ json: { hostRole: 'primary' }, status: 200 });
      expect(
        await harness.call({ method: 'POST', path: HOST_CONTROL_PATHS.libraryPrimary }),
      ).toMatchObject({ status: 409 });

      // Mirror-only endpoints return 409 on a non-mirror host.
      expect(
        await harness.call({ method: 'GET', path: HOST_CONTROL_PATHS.libraryMirror }),
      ).toMatchObject({ status: 409 });
      expect(
        await harness.call({
          body: { throughSequence: 1 },
          method: 'POST',
          path: HOST_CONTROL_PATHS.libraryMirrorApproval,
        }),
      ).toMatchObject({ status: 409 });
      expect(
        await harness.call({
          body: { primaryOrigin: 'https://127.0.0.1:1' },
          method: 'PUT',
          path: HOST_CONTROL_PATHS.libraryMirrorPrimaryAddress,
        }),
      ).toMatchObject({ status: 409 });
      expect(
        await harness.call({
          body: { code: 'ABCD-EFGH', location: '/photos', primaryOrigin: 'http://127.0.0.1:1' },
          method: 'POST',
          path: HOST_CONTROL_PATHS.libraryMirror,
        }),
      ).toMatchObject({ status: 400 });
    } finally {
      harness.close();
    }
  });

  test('lists held edits for an owner and records decisions via control routes', async () => {
    const nowMs = 1_700_000_000_000;
    let activeNotes: HostNotes | null = null;
    const harness = createFakeControlHarness({
      getNotes: () => activeNotes,
      nowMs: () => nowMs,
    });
    const notes = new HostNotes({
      db: harness.db,
      library: makeFakeNotesLibrary(),
      nowMs: () => nowMs,
      onChangesToLog: () => {
        // No-op in direct unit test.
      },
    });
    try {
      // Before the host is primary, notes routes return 409.
      expect(
        await harness.call({ method: 'GET', path: HOST_CONTROL_PATHS.notesForOwner }),
      ).toMatchObject({ status: 409 });

      activeNotes = notes;
      const laptop = pairDevice(harness.db, 'laptop');
      const note = makeNote(
        laptop,
        { folder: { fileIdHint: null, path: 'Trips' }, kind: 'rate-folder', rating: 3 },
        { counter: 0, wallTimeMs: nowMs + 2 * DAY_MS },
      );
      sendNotes(harness.db, laptop, [note]);
      notes.applier.wake();
      await notes.applier.whenIdle();

      const listed = await harness.call({ method: 'GET', path: HOST_CONTROL_PATHS.notesForOwner });
      expect(listed).toMatchObject({
        json: {
          failedDevices: [],
          questions: [{ deviceId: 'laptop', waiting: 'clock-too-far-ahead' }],
        },
        status: 200,
      });

      const opId = (listed.json as { questions: { opId: string }[] }).questions[0]?.opId ?? '';
      expect(
        await harness.call({
          body: { decision: 'apply', opId },
          method: 'POST',
          path: HOST_CONTROL_PATHS.notesDecision,
        }),
      ).toMatchObject({ status: 409 });

      const unknownOpId = `${opId.slice(0, -1)}${opId.endsWith('0') ? '1' : '0'}`;
      expect(
        await harness.call({
          body: { decision: 'set-aside', opId: unknownOpId },
          method: 'POST',
          path: HOST_CONTROL_PATHS.notesDecision,
        }),
      ).toMatchObject({ status: 404 });

      expect(
        await harness.call({
          body: { decision: 'set-aside', opId },
          method: 'POST',
          path: HOST_CONTROL_PATHS.notesDecision,
        }),
      ).toMatchObject({ status: 200 });

      await notes.applier.whenIdle();
      expect(
        await harness.call({ method: 'GET', path: HOST_CONTROL_PATHS.notesForOwner }),
      ).toMatchObject({ json: { questions: [] }, status: 200 });
    } finally {
      await notes.close();
      harness.close();
    }
  });
});
