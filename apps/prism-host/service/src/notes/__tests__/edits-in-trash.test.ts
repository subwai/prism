import {
  applyNotes,
  type FileContent,
  MEDIA,
  openPrimaryLibrary,
  TEST_HOST_KEY,
} from '#notes/__tests__/primary-library';
import {
  identityOf,
  makeNote,
  pairDevice,
  resultsOf,
  sendNotes,
} from '#notes/__tests__/test-notes';
import { makeBytes } from '#notes/uploads/__tests__/upload-temp';
import { keepTestPrimaryRecord, readLoggedEntries } from '#operations/__tests__/test-operations';
import { trashService } from '@prism/library';
import { readExif } from '@prism/media';
import { defaultTrashChoices } from '@prism/shared';
import { hashTrashPlan, type NoteEdit } from '@prism/sync';
import { copyFile, mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Edits a device made before it heard that their files went to Prism's Trash.

/** A primary's library with `files`, a desktop that trashes them and a laptop whose edits are late. */
async function openLibraryWithLateEdits(files: Record<string, FileContent>) {
  const { hostDb, notes, root, runtime } = await openPrimaryLibrary(files);
  const desktop = pairDevice(hostDb, 'desktop');
  const laptop = pairDevice(hostDb, 'laptop');
  keepTestPrimaryRecord(hostDb, { hostKey: TEST_HOST_KEY, owner: desktop });
  const trash = trashService(runtime.library);
  return {
    /** Applies the laptop's `edit`, and gives what became of it. */
    applyLate: async (edit: NoteEdit) => {
      sendNotes(hostDb, laptop, [makeNote(laptop, edit)]);
      await applyNotes(notes);
      return resultsOf(hostDb, laptop).at(-1)?.outcome;
    },
    /** Every change in the operation log so far. */
    loggedChanges: async () => {
      runtime.primary?.operations.wake();
      await runtime.primary?.operations.whenIdle();
      return readLoggedEntries(hostDb).map(({ change }) => change);
    },
    /** Puts back everything in the Trash. */
    putBackAll: async () => {
      const batches = (await trash.prismTrash())?.batches ?? [];
      for (const { id } of batches) {
        // oxlint-disable-next-line no-await-in-loop -- one batch or two, in order
        await trash.putBackTrashBatch(id);
      }
    },
    root,
    /** Has the desktop move the file at `id` to the Trash. */
    trashOne: async (id: string) => {
      const planned = await identityOf(root, id);
      const note = makeNote(desktop, {
        kind: 'trash',
        planHash: hashTrashPlan([id]),
        plannedEntries: [planned],
        scope: {
          decisions: {},
          defaults: defaultTrashChoices().defaults,
          depth: 'direct',
          filter: {},
          folderPath: path.posix.dirname(id),
          search: path.posix.basename(id),
        },
      });
      sendNotes(hostDb, desktop, [note]);
      await applyNotes(notes);
      expect(resultsOf(hostDb, desktop).at(-1)?.outcome).toEqual({ kind: 'applied' });
    },
  };
}

/** Moves the entry at `id` into a batch of the Trash named `batch`, as a Mac over a share does. */
async function moveToNewBatch(root: string, batch: string, id: string): Promise<void> {
  const trashed = path.join(root, '.prism-trash', batch, id);
  await mkdir(path.dirname(trashed), { recursive: true });
  await rename(path.join(root, id), trashed);
}

describe('an edit of a file that went to Prism’s Trash', () => {
  it('writes a rating into the photo there, which has it once put back', async () => {
    const library = await openLibraryWithLateEdits({ 'Trips/beach.jpg': MEDIA.photo });
    const { applyLate, loggedChanges, putBackAll, root, trashOne } = library;
    const saw = await identityOf(root, 'Trips/beach.jpg');
    await trashOne('Trips/beach.jpg');

    expect(await applyLate({ file: saw, kind: 'rate-file', rating: 4 })).toEqual({
      kind: 'applied',
    });

    // Mirrors have the photo in their Trash too, so the log tells them of the rating there.
    const [trashed, rated] = await loggedChanges();
    expect(trashed).toMatchObject({ fromPath: 'Trips/beach.jpg', kind: 'trash' });
    const trashPath = trashed?.kind === 'trash' ? trashed.trashPath : '';
    expect(rated).toMatchObject({ kind: 'change-file', path: trashPath });

    await putBackAll();
    expect((await readExif(path.join(root, 'Trips/beach.jpg'))).rating).toBe(4);
    // It is still known as the photo the laptop saw, though the rating changed the file.
    expect(await applyLate({ file: saw, kind: 'rename-file', newName: 'sunset.jpg' })).toEqual({
      kind: 'applied',
    });
  });

  it('writes a keyword into a video there', async () => {
    const library = await openLibraryWithLateEdits({ 'Trips/clip.mp4': MEDIA.clip });
    const { applyLate, putBackAll, root, trashOne } = library;
    const saw = await identityOf(root, 'Trips/clip.mp4');
    await trashOne('Trips/clip.mp4');

    expect(
      await applyLate({ action: 'add', file: saw, keyword: 'Beach', kind: 'change-keyword' }),
    ).toEqual({ kind: 'applied' });

    await putBackAll();
    expect((await readExif(path.join(root, 'Trips/clip.mp4'))).tags).toEqual(['Beach']);
  });

  it('finds a photo whose whole folder was trashed', async () => {
    const library = await openLibraryWithLateEdits({
      'Trips/Rome/a.jpg': MEDIA.photo,
      'Trips/b.jpg': MEDIA.photo,
    });
    const { applyLate, putBackAll, root } = library;
    const saw = await identityOf(root, 'Trips/Rome/a.jpg');
    await moveToNewBatch(root, 'batch', 'Trips/Rome');

    expect(await applyLate({ file: saw, kind: 'rate-file', rating: 3 })).toEqual({
      kind: 'applied',
    });
    await putBackAll();
    expect((await readExif(path.join(root, 'Trips/Rome/a.jpg'))).rating).toBe(3);
  });

  it('sets a rename aside, saying to put the photo back first', async () => {
    const library = await openLibraryWithLateEdits({ 'Trips/beach.jpg': MEDIA.photo });
    const saw = await identityOf(library.root, 'Trips/beach.jpg');
    await library.trashOne('Trips/beach.jpg');

    expect(
      await library.applyLate({ file: saw, kind: 'rename-file', newName: 'sunset.jpg' }),
    ).toEqual({
      detail: '“Trips/beach.jpg” is in Prism’s Trash. Put it back first, then rename it.',
      kind: 'set-aside',
      reason: 'cannot-apply',
    });
  });

  it('tells apart two photos trashed from one path, and never guesses', async () => {
    const other = Buffer.concat([MEDIA.photo, makeBytes(10)]);
    const library = await openLibraryWithLateEdits({ 'Trips/beach.jpg': MEDIA.photo });
    const { applyLate, root } = library;
    const beach = path.join(root, 'Trips/beach.jpg');
    const saw = await identityOf(root, 'Trips/beach.jpg');
    await moveToNewBatch(root, 'first', 'Trips/beach.jpg');
    await writeFile(beach, other);
    await moveToNewBatch(root, 'second', 'Trips/beach.jpg');
    const inBatch = (batch: string) => path.join(root, '.prism-trash', batch, 'Trips/beach.jpg');

    // Neither is a photo of another size.
    const unknown = { ...saw, sizeBytes: 1 };
    expect(await applyLate({ file: unknown, kind: 'rate-file', rating: 1 })).toMatchObject({
      kind: 'set-aside',
      reason: 'changed-outside',
    });

    // Only the first is the photo the laptop saw.
    expect(await applyLate({ file: saw, kind: 'rate-file', rating: 4 })).toEqual({
      kind: 'applied',
    });
    expect((await readExif(inBatch('first'))).rating).toBe(4);
    expect((await readExif(inBatch('second'))).rating ?? null).toBeNull();

    // With the same photo there twice, either could be the one.
    await copyFile(inBatch('first'), inBatch('second'));
    const nowSaw = await identityOf(root, '.prism-trash/second/Trips/beach.jpg');
    expect(
      await applyLate({
        file: { ...nowSaw, path: 'Trips/beach.jpg' },
        kind: 'rate-file',
        rating: 1,
      }),
    ).toEqual({
      detail:
        '“Trips/beach.jpg” is in Prism’s Trash more than once, and Prism can’t tell which one was edited.',
      kind: 'set-aside',
      reason: 'cannot-apply',
    });
    expect((await readExif(inBatch('second'))).rating).toBe(4);
  });
});
