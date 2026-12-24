import { closeHostDatabase, openHostDatabase } from '#database/open';
import { makeFakeNotesLibrary } from '#notes/__tests__/fake-notes-library';
import { makeNote, pairDevice, resultsOf, sendNotes } from '#notes/__tests__/test-notes';
import { HostNotes } from '#notes/host-notes';
import { checkOwnerGate, OWNER_CONFIRMATION_LIMIT } from '#notes/owner-confirmation';
import { describe, expect, it, onTestFinished } from 'vitest';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW_MS = 1_700_000_000_000;

function openInMemoryNotes(
  options: {
    folderCounts?: Record<string, number>;
    ownerConfirmationLimit?: number;
  } = {},
) {
  const hostDb = openHostDatabase(':memory:');
  const folders = new Set(Object.keys(options.folderCounts ?? {}));
  const files = new Map<string, { modifiedTimeMs: number; sizeBytes: number }>([
    ['beach.jpg', { modifiedTimeMs: 1000, sizeBytes: 2048 }],
  ]);
  const baseLibrary = makeFakeNotesLibrary();
  const library = {
    ...baseLibrary,
    countInside: (folderPath: string) => options.folderCounts?.[folderPath] ?? 0,
    look: (entryPath: string) => {
      if (folders.has(entryPath)) {
        return Promise.resolve({ kind: 'folder' as const });
      }
      const file = files.get(entryPath);
      return Promise.resolve(file ? { kind: 'file' as const, ...file } : null);
    },
    namesIn: () => Promise.resolve([...folders]),
    rename: (from: string, newName: string) => {
      if (folders.delete(from)) {
        folders.add(newName);
      }
      return Promise.resolve();
    },
  };
  const notes = new HostNotes({
    db: hostDb,
    library,
    nowMs: () => NOW_MS,
    onChangesToLog: () => {
      // No-op in direct unit test.
    },
    ownerConfirmationLimit: options.ownerConfirmationLimit,
  });
  onTestFinished(async () => {
    await notes.close();
    closeHostDatabase(hostDb);
  });
  return {
    apply: async () => {
      notes.applier.wake();
      await notes.applier.whenIdle();
    },
    folders,
    hostDb,
    notes,
  };
}

const BEACH_IDENTITY = {
  afterOwnNote: null,
  contentFingerprint: null,
  fileIdHint: null,
  modifiedTimeMs: 1000,
  path: 'beach.jpg',
  sizeBytes: 2048,
};

describe('notes held before they are applied', () => {
  it('holds a note whose clock is more than a day ahead, and later ones behind it, until an owner sets it aside', async () => {
    const { apply, hostDb, notes } = openInMemoryNotes();
    const laptop = pairDevice(hostDb, 'laptop');
    const ahead = makeNote(
      laptop,
      { file: BEACH_IDENTITY, kind: 'rate-file', rating: 5 },
      { counter: 0, wallTimeMs: NOW_MS + 2 * DAY_MS },
    );
    sendNotes(hostDb, laptop, [
      ahead,
      makeNote(
        laptop,
        { file: BEACH_IDENTITY, kind: 'rate-file', rating: 2 },
        { counter: 0, wallTimeMs: NOW_MS },
      ),
    ]);

    await apply();
    expect(notes.applier.waitOf('laptop')).toMatchObject({ kind: 'clock-too-far-ahead' });
    expect(resultsOf(hostDb, laptop)).toEqual([]);
    const [question] = notes.applier.ownerQuestions();
    expect(question).toMatchObject({
      decisions: ['set-aside'],
      deviceId: 'laptop',
      sequence: 1,
      waiting: 'clock-too-far-ahead',
    });
    const opId = question?.opId ?? '';

    // Applied, it would beat every later edit of the rating until its time came.
    expect(notes.decide({ decision: 'apply', opId })).toMatchObject({ kind: 'refused' });
    expect(notes.decide({ decision: 'set-aside', opId })).toEqual({ kind: 'recorded' });
    await apply();

    expect(resultsOf(hostDb, laptop).map(({ outcome }) => outcome.kind)).toEqual([
      'set-aside',
      'applied',
    ]);
    expect(notes.applier.ownerQuestions()).toEqual([]);
  });

  it('checks the default 500-item owner confirmation boundary directly', () => {
    expect(OWNER_CONFIRMATION_LIMIT).toBe(500);
    expect(checkOwnerGate({ itemCount: 500, ownerDecision: null })).toEqual({ kind: 'go-ahead' });
    expect(checkOwnerGate({ itemCount: 501, ownerDecision: null })).toEqual({
      itemCount: 501,
      kind: 'waiting-for-owner',
    });
    expect(checkOwnerGate({ itemCount: 501, ownerDecision: 'apply' })).toEqual({
      kind: 'go-ahead',
    });
    expect(checkOwnerGate({ itemCount: 3, ownerDecision: 'set-aside' })).toEqual({
      kind: 'set-aside-by-owner',
    });
  });

  it('holds a rename over the owner confirmation limit for an owner, who applies it', async () => {
    const { apply, folders, hostDb, notes } = openInMemoryNotes({
      folderCounts: { Big: 3, Small: 1 },
      ownerConfirmationLimit: 2,
    });
    const laptop = pairDevice(hostDb, 'laptop');
    sendNotes(hostDb, laptop, [
      makeNote(
        laptop,
        { folder: { fileIdHint: null, path: 'Small' }, kind: 'rename-folder', newName: 'Little' },
        { counter: 0, wallTimeMs: NOW_MS },
      ),
      makeNote(
        laptop,
        { folder: { fileIdHint: null, path: 'Big' }, kind: 'rename-folder', newName: 'Large' },
        { counter: 1, wallTimeMs: NOW_MS },
      ),
    ]);

    await apply();
    // A folder counts with everything inside it: 3 files and itself.
    expect(resultsOf(hostDb, laptop).map(({ outcome }) => outcome.kind)).toEqual(['applied']);
    expect(notes.applier.waitOf('laptop')).toMatchObject({
      itemCount: 4,
      kind: 'waiting-for-owner',
    });
    const [question] = notes.applier.ownerQuestions();
    expect(question).toMatchObject({
      decisions: ['apply', 'set-aside'],
      noteKind: 'rename-folder',
      waiting: 'too-many-items',
    });

    expect(notes.decide({ decision: 'apply', opId: question?.opId ?? '' })).toEqual({
      kind: 'recorded',
    });
    await apply();

    expect(resultsOf(hostDb, laptop).map(({ outcome }) => outcome.kind)).toEqual([
      'applied',
      'applied',
    ]);
    expect([...folders].toSorted()).toEqual(['Large', 'Little']);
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
    expect(notes.applier.waitOf('broken')).toMatchObject({ kind: 'failed' });
    expect(notes.applier.failedDevices()).toEqual([
      { detail: expect.stringContaining('no longer reads'), deviceId: 'broken' },
    ]);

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
    expect(notes.applier.waitOf('broken')).toMatchObject({ kind: 'failed' });
  });
});
