import { applyNotes, MEDIA, openPrimaryLibrary } from '#notes/__tests__/primary-library';
import {
  identityOf,
  makeNote,
  pairDevice,
  resultsOf,
  sendNotes,
} from '#notes/__tests__/test-notes';
import { makeBytes } from '#notes/uploads/__tests__/upload-temp';
import { readdir } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

const DAY_MS = 24 * 60 * 60 * 1000;

/** `count` small files in the folder `folder`, by library path. */
function filesIn(folder: string, count: number): Record<string, Buffer> {
  return Object.fromEntries(
    Array.from({ length: count }, (_unused, index) => [
      `${folder}/${index}.bin`,
      makeBytes(16, index),
    ]),
  );
}

describe('notes held before they are applied', () => {
  it('holds a note whose clock is more than a day ahead, and later ones behind it, until an owner sets it aside', async () => {
    const { hostDb, notes, root } = await openPrimaryLibrary({ 'beach.jpg': MEDIA.photo });
    const laptop = pairDevice(hostDb, 'laptop');
    const saw = await identityOf(root, 'beach.jpg');
    const ahead = makeNote(
      laptop,
      { file: saw, kind: 'rate-file', rating: 5 },
      { counter: 0, wallTimeMs: Date.now() + 2 * DAY_MS },
    );
    sendNotes(hostDb, laptop, [
      ahead,
      makeNote(laptop, { file: saw, kind: 'rate-file', rating: 2 }),
    ]);

    await applyNotes(notes);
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
    await applyNotes(notes);

    expect(resultsOf(hostDb, laptop).map(({ outcome }) => outcome.kind)).toEqual([
      'set-aside',
      'applied',
    ]);
    expect(notes.applier.ownerQuestions()).toEqual([]);
  });

  it('holds a rename of more than 500 items for an owner, who applies it', async () => {
    const { hostDb, notes, root } = await openPrimaryLibrary({
      ...filesIn('Big', 501),
      ...filesIn('Small', 3),
    });
    const laptop = pairDevice(hostDb, 'laptop');
    sendNotes(hostDb, laptop, [
      makeNote(laptop, {
        folder: { fileIdHint: null, path: 'Small' },
        kind: 'rename-folder',
        newName: 'Little',
      }),
      makeNote(laptop, {
        folder: { fileIdHint: null, path: 'Big' },
        kind: 'rename-folder',
        newName: 'Large',
      }),
    ]);

    await applyNotes(notes);
    // A folder counts with everything inside it: 501 files and itself.
    expect(resultsOf(hostDb, laptop).map(({ outcome }) => outcome.kind)).toEqual(['applied']);
    expect(notes.applier.waitOf('laptop')).toMatchObject({
      itemCount: 502,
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
    await applyNotes(notes);

    expect(resultsOf(hostDb, laptop).map(({ outcome }) => outcome.kind)).toEqual([
      'applied',
      'applied',
    ]);
    expect((await readdir(root)).filter((name) => !name.startsWith('.')).toSorted()).toEqual([
      'Large',
      'Little',
    ]);
  });

  it('holds only the device whose note fails unexpectedly, and goes on with the others', async () => {
    const { hostDb, notes, root } = await openPrimaryLibrary({ 'beach.jpg': MEDIA.photo });
    const broken = pairDevice(hostDb, 'broken');
    const laptop = pairDevice(hostDb, 'laptop');
    const saw = await identityOf(root, 'beach.jpg');
    sendNotes(hostDb, broken, [makeNote(broken, { file: saw, kind: 'rate-file', rating: 1 })]);
    sendNotes(hostDb, laptop, [makeNote(laptop, { file: saw, kind: 'rate-file', rating: 4 })]);
    // The broken device's stored note no longer reads, as a damaged database would leave it.
    hostDb.$client
      .prepare("UPDATE notes SET note_json = 'not a note' WHERE device_id = 'broken'")
      .run();

    await applyNotes(notes);

    expect(resultsOf(hostDb, laptop).map(({ outcome }) => outcome)).toEqual([{ kind: 'applied' }]);
    expect(notes.applier.waitOf('broken')).toMatchObject({ kind: 'failed' });
    expect(notes.applier.failedDevices()).toEqual([
      { detail: expect.stringContaining('no longer reads'), deviceId: 'broken' },
    ]);

    // Woken again, the device is still held, and the others are not held up behind it.
    sendNotes(hostDb, laptop, [makeNote(laptop, { file: saw, kind: 'rate-file', rating: 5 })]);
    await applyNotes(notes);
    expect(resultsOf(hostDb, laptop)).toHaveLength(2);
    expect(notes.applier.waitOf('broken')).toMatchObject({ kind: 'failed' });
  });
});
