import { loadOrCreateHostIdentity } from '#auth/identity';
import { applyNotes, MEDIA, openPrimaryLibrary } from '#notes/__tests__/primary-library';
import {
  identityOf,
  makeNote,
  pairDevice,
  resultsOf,
  sendNotes,
} from '#notes/__tests__/test-notes';
import { makeTempFolder } from '#notes/uploads/__tests__/upload-temp';
import { type LibraryRoot, updateHostLibraryRoot } from '#repositories/host-identity';
import { movePrimaryLibrary } from '#server/move-primary-library';
import { readVolumeIdentity } from '@prism/library';
import { cp, rename } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from 'vitest';

/** The folder and disk to save for a library in `folder`. */
async function rootAt(folder: string): Promise<LibraryRoot> {
  const { rootFileId, volumeId } = await readVolumeIdentity(folder);
  return { libraryRootFileId: rootFileId, libraryRootPath: folder, libraryVolumeId: volumeId };
}

/** An open primary's library of one photo, a laptop that edits it, and a way to move it. */
async function openLibraryToMove() {
  const primary = await openPrimaryLibrary({ 'Trips/beach.jpg': MEDIA.photo });
  const { hostDb: db, root, runtime } = primary;
  loadOrCreateHostIdentity(db);
  updateHostLibraryRoot(db, { ...(await rootAt(root)), libraryId: runtime.libraryId });
  const move = async (folder: string) =>
    movePrimaryLibrary({
      db,
      host: loadOrCreateHostIdentity(db),
      library: runtime,
      newRoot: await rootAt(folder),
    });
  const laptop = pairDevice(db, 'laptop');
  const rateBeach = async () =>
    sendNotes(db, laptop, [
      makeNote(laptop, {
        file: await identityOf(root, 'Trips/beach.jpg'),
        kind: 'rate-file',
        rating: 4,
      }),
    ]);
  const countResults = () => resultsOf(db, laptop).length;
  return {
    ...primary,
    countResults,
    folderNow: () => loadOrCreateHostIdentity(db),
    move,
    rateBeach,
  };
}

test('refuses a folder without the library’s files, and goes on where it was', async () => {
  const { countResults, folderNow, move, notes, rateBeach, root } = await openLibraryToMove();

  expect(await move(await makeTempFolder())).toMatch(/“Trips\/beach.jpg” isn’t there/u);
  expect(folderNow().libraryRootPath).toBe(root);
  await rateBeach();
  await applyNotes(notes);
  expect(countResults()).toBe(1);
});

test('moves to a whole copy as the same library, and holds edits until it is opened', async () => {
  const { countResults, folderNow, move, notes, rateBeach, root, runtime } =
    await openLibraryToMove();
  const copy = await makeTempFolder();
  await cp(root, copy, { preserveTimestamps: true, recursive: true });

  expect(await move(copy)).toBeNull();
  expect(folderNow()).toMatchObject({ libraryId: runtime.libraryId, libraryRootPath: copy });
  // Applied now, the edit would only reach the folder the library left.
  await rateBeach();
  await applyNotes(notes);
  expect(countResults()).toBe(0);
  expect(await move(copy)).toMatch(/already checking/u);
});

test('takes the library’s own folder under another name, whatever is in it', async () => {
  const { folderNow, move, root } = await openLibraryToMove();
  const moved = path.join(await makeTempFolder(), 'Photos');
  await rename(root, moved);

  expect(await move(moved)).toBeNull();
  expect(folderNow().libraryRootPath).toBe(moved);
});

test('leaves the library alone when its folder is chosen again', async () => {
  const { move, notes, root } = await openLibraryToMove();
  expect(await move(root)).toBeNull();
  expect(notes.applier.isPaused).toBe(false);
});
