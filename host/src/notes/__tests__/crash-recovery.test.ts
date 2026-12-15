import { closeHostDatabase, openHostDatabase } from '#database/open';
import { APPLY_JOURNAL_FILE_NAME } from '#library/host-library-setup';
import {
  applyNotes,
  openPrimaryLibrary,
  writeLibraryFiles,
} from '#notes/__tests__/primary-library';
import { makeNote, pairDevice, resultsOf, sendNotes } from '#notes/__tests__/test-notes';
import { findNextNote } from '#notes/device-sequence';
import { expectSameBytes, makeBytes, makeTempFolder } from '#notes/uploads/__tests__/upload-temp';
import { markApplyStarted } from '#repositories/notes';
import { readFileId } from '@prism/fs-native';
import { ApplyJournal } from '@prism/library';
import { open, readdir, readFile, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';

describe('a crash midway through applying a note', () => {
  it('is finished or undone from the apply journal before any note is applied', async () => {
    const root = await makeTempFolder('prism-notes-crash-');
    const dataDir = await makeTempFolder('prism-notes-crash-data-');
    const bytes = makeBytes(4096);
    await writeLibraryFiles(root, { 'a.bin': bytes });
    const file = path.join(root, 'a.bin');

    // A write of four bytes in place that a power cut stopped after two.
    const stats = await stat(file);
    const opening = ApplyJournal.open(path.join(dataDir, APPLY_JOURNAL_FILE_NAME));
    if (opening.kind !== 'opened') {
      throw new Error('The journal should be free.');
    }
    opening.journal.recordInPlace({
      before: { fileId: await readFileId(file), mtimeMs: stats.mtimeMs, size: stats.size },
      changes: [
        { after: Buffer.from([1, 2, 3, 4]), before: bytes.subarray(100, 104), position: 100 },
      ],
      path: 'a.bin',
    });
    opening.journal.close();
    const handle = await open(file, 'r+');
    await handle.write(Buffer.from([1, 2]), 0, 2, 100);
    await handle.close();

    const { close, notes } = await openPrimaryLibrary({}, { dataDir, root });
    await applyNotes(notes);

    expectSameBytes(await readFile(file), bytes);
    await close();
    const reopened = ApplyJournal.open(path.join(dataDir, APPLY_JOURNAL_FILE_NAME));
    expect(reopened.kind === 'opened' && reopened.journal.count()).toBe(0);
    if (reopened.kind === 'opened') {
      reopened.journal.close();
    }
  });

  it('finishes a note whose change reached the library before its result was recorded', async () => {
    const hostDb = openHostDatabase(':memory:');
    onTestFinished(() => closeHostDatabase(hostDb));
    const { root, close } = await openPrimaryLibrary(
      { 'Trips/IMG_1.jpg': makeBytes(64) },
      { hostDb },
    );
    const laptop = pairDevice(hostDb, 'laptop');
    const stats = await stat(path.join(root, 'Trips/IMG_1.jpg'));
    const note = makeNote(laptop, {
      file: {
        afterOwnNote: null,
        contentFingerprint: null,
        fileIdHint: null,
        modifiedTimeMs: stats.mtimeMs,
        path: 'Trips/IMG_1.jpg',
        sizeBytes: stats.size,
      },
      kind: 'rename-file',
      newName: 'beach.jpg',
    });
    await close();

    // The host kept the note, started it, renamed the file, and stopped before recording it.
    sendNotes(hostDb, laptop, [note]);
    const next = findNextNote(hostDb, 'laptop');
    markApplyStarted(hostDb, next.kind === 'next' ? next.note.opId : '');
    await rename(path.join(root, 'Trips/IMG_1.jpg'), path.join(root, 'Trips/beach.jpg'));

    const restarted = await openPrimaryLibrary({}, { hostDb, root });
    await applyNotes(restarted.notes);

    expect(resultsOf(hostDb, laptop).map(({ outcome }) => outcome)).toEqual([{ kind: 'applied' }]);
    expect(await readdir(path.join(root, 'Trips'))).toEqual(['beach.jpg']);
  });
});
