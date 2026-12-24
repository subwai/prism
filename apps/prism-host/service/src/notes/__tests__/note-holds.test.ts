import { closeHostDatabase, openHostDatabase } from '#database/open';
import { makeFakeNotesLibrary } from '#notes/__tests__/fake-notes-library';
import {
  makeNote,
  pairDevice,
  resultsOf,
  sendNotes,
  type TestDevice,
} from '#notes/__tests__/test-notes';
import { NoteApplier } from '#notes/note-applier';
import type { Rating } from '@prism/shared';
import { describe, expect, it, onTestFinished } from 'vitest';

const NOW_MS = 1_700_000_000_000;

const BEACH_IDENTITY = {
  afterOwnNote: null,
  contentFingerprint: null,
  fileIdHint: null,
  modifiedTimeMs: 1000,
  path: 'beach.jpg',
  sizeBytes: 2048,
};

function openInMemoryNotes() {
  const hostDb = openHostDatabase(':memory:');
  const library = makeFakeNotesLibrary();
  library.seedFile(BEACH_IDENTITY.path, BEACH_IDENTITY.sizeBytes, BEACH_IDENTITY.modifiedTimeMs);
  const notes = new NoteApplier({
    db: hostDb,
    library,
    nowMs: () => NOW_MS,
    onChangesToLog: () => {
      // No-op in direct unit test.
    },
  });
  onTestFinished(async () => {
    await notes.close();
    closeHostDatabase(hostDb);
  });
  return {
    apply: async () => {
      notes.wake();
      await notes.whenIdle();
    },
    hostDb,
    notes,
  };
}

/** The device's next note, which rates the photo at `wallTimeMs` by its clock. */
function rateBeach(device: TestDevice, rating: Rating, wallTimeMs: number) {
  return makeNote(
    device,
    { file: BEACH_IDENTITY, kind: 'rate-file', rating },
    { counter: 0, wallTimeMs },
  );
}

describe('notes held before they are applied', () => {
  it('never holds a device whose clock is ahead, and takes its edits as made when they arrived', async () => {
    const { apply, hostDb } = openInMemoryNotes();
    const laptop = pairDevice(hostDb, 'laptop');
    const desktop = pairDevice(hostDb, 'desktop');
    const inTwoDays = NOW_MS + 2 * 24 * 60 * 60 * 1000;

    // Both arrive at once, and the second still wins, as the laptop made it later.
    const fromLaptop = [rateBeach(laptop, 1, inTwoDays), rateBeach(laptop, 2, inTwoDays + 1)];
    sendNotes(hostDb, laptop, fromLaptop, NOW_MS);
    await apply();
    // The desktop rates it a second later by a right clock.
    sendNotes(hostDb, desktop, [rateBeach(desktop, 4, NOW_MS + 1000)], NOW_MS + 1000);
    await apply();

    const outcomes = [laptop, desktop].map((device) =>
      resultsOf(hostDb, device).map(({ outcome }) => outcome.kind),
    );
    expect(outcomes).toEqual([['applied', 'applied'], ['applied']]);
  });

  it('holds only the device whose note fails unexpectedly, and goes on with the others', async () => {
    const { apply, hostDb, notes } = openInMemoryNotes();
    const broken = pairDevice(hostDb, 'broken');
    const laptop = pairDevice(hostDb, 'laptop');
    sendNotes(hostDb, broken, [
      makeNote(
        broken,
        { file: BEACH_IDENTITY, kind: 'rate-file', rating: 1 },
        { counter: 0, wallTimeMs: NOW_MS },
      ),
    ]);
    sendNotes(hostDb, laptop, [
      makeNote(
        laptop,
        { file: BEACH_IDENTITY, kind: 'rate-file', rating: 4 },
        { counter: 0, wallTimeMs: NOW_MS },
      ),
    ]);
    // The broken device's stored note no longer reads, as a damaged database would leave it.
    hostDb.$client
      .prepare("UPDATE notes SET note_json = 'not a note' WHERE device_id = 'broken'")
      .run();

    await apply();

    expect(resultsOf(hostDb, laptop).map(({ outcome }) => outcome)).toEqual([{ kind: 'applied' }]);
    expect(notes.waitOf('broken')).toMatchObject({
      detail: expect.stringContaining('no longer reads'),
      kind: 'failed',
    });

    // Woken again, the device is still held, and the others are not held up behind it.
    sendNotes(hostDb, laptop, [
      makeNote(
        laptop,
        { file: BEACH_IDENTITY, kind: 'rate-file', rating: 5 },
        { counter: 1, wallTimeMs: NOW_MS },
      ),
    ]);
    await apply();
    expect(resultsOf(hostDb, laptop)).toHaveLength(2);
    expect(notes.waitOf('broken')).toMatchObject({ kind: 'failed' });
  });
});
