import { closeHostDatabase, openHostDatabase } from '#database/open';
import type { HostLibraryRuntime } from '#library/host-library';
import { makeFakeNotesLibrary } from '#notes/__tests__/fake-notes-library';
import { makeNote, pairDevice, resultsOf, sendNotes } from '#notes/__tests__/test-notes';
import { HostNotes } from '#notes/host-notes';
import { makeTempFolder } from '#notes/uploads/__tests__/upload-temp';
import type { HostCatalogEntryRecord } from '#repositories/catalog-entries';
import {
  insertHostIdentity,
  type LibraryRoot,
  readHostIdentity,
  updateHostLibraryRoot,
} from '#repositories/host-identity';
import { movePrimaryLibrary } from '#server/move-primary-library';
import { readVolumeIdentity } from '@prism/library';
import { LIBRARY_FOLDER_ID } from '@prism/shared';
import { generateDeviceIdentity } from '@prism/sync';
import { cp, mkdir, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

const NOW_MS = 1_700_000_000_000;
const HOST_CERT = generateDeviceIdentity({ commonName: 'Move Test Host' });
const HOST_PUBLIC_KEY_BASE64 = Buffer.from(HOST_CERT.publicKeyDer).toString('base64');

/** The folder and disk to save for a library in `folder`. */
async function rootAt(folder: string): Promise<LibraryRoot> {
  const { rootFileId, volumeId } = await readVolumeIdentity(folder);
  return { libraryRootFileId: rootFileId, libraryRootPath: folder, libraryVolumeId: volumeId };
}

/** A lightweight primary library of one photo on disk, with real `HostNotes` and `:memory:` DB. */
async function openLibraryToMove() {
  const root = await makeTempFolder('prism-move-library-');
  await mkdir(path.join(root, 'Trips'), { recursive: true });
  const beachPath = path.join(root, 'Trips/beach.jpg');
  await writeFile(beachPath, 'beach-bytes');
  const beachStat = await stat(beachPath);

  const db = openHostDatabase(':memory:');
  insertHostIdentity(db, {
    certificatePem: HOST_CERT.certificatePem,
    hostId: 'move-host',
    libraryId: 'test-library',
    libraryRootFileId: null,
    libraryRootPath: null,
    libraryVolumeId: null,
    name: 'Move Host',
    privateKeyPem: HOST_CERT.privateKeyPem,
    role: 'primary',
    spkiFingerprint: HOST_CERT.fingerprint,
  });
  updateHostLibraryRoot(db, { ...(await rootAt(root)), libraryId: 'test-library' });

  const notesLib = makeFakeNotesLibrary();
  notesLib.seedFile('Trips/beach.jpg', beachStat.size, beachStat.mtimeMs);
  const notes = new HostNotes({
    db,
    library: notesLib,
    nowMs: () => NOW_MS,
    onChangesToLog: () => {
      // No-op in direct unit test.
    },
  });
  onTestFinished(async () => {
    await notes.close();
    closeHostDatabase(db);
  });

  const entriesByFolder: Record<string, HostCatalogEntryRecord[]> = {
    [LIBRARY_FOLDER_ID]: [
      { entry: 1, id: 'Trips', inode: '1', kind: 0, modifiedMs: 1000, size: null },
    ],
    Trips: [
      {
        entry: 2,
        id: 'Trips/beach.jpg',
        inode: '2',
        kind: 1,
        modifiedMs: beachStat.mtimeMs,
        size: beachStat.size,
      },
    ],
  };

  const runtime = {
    library: {
      catalog: {
        call: () => Promise.resolve({ lastMs: NOW_MS }),
        committed: () => Promise.resolve(),
      },
    },
    libraryId: 'test-library',
    listEntriesInFolder: (folderId: string) => entriesByFolder[folderId] ?? [],
    primary: { notes },
  } as unknown as HostLibraryRuntime;

  const readIdentity = () => {
    const record = readHostIdentity(db);
    if (!record) {
      throw new Error('Missing host identity.');
    }
    return {
      ...record,
      publicKeyDer: HOST_CERT.publicKeyDer,
      publicKeyDerBase64: HOST_PUBLIC_KEY_BASE64,
    };
  };

  const move = async (folder: string) =>
    movePrimaryLibrary({
      db,
      host: readIdentity(),
      library: runtime,
      newRoot: await rootAt(folder),
    });

  const laptop = pairDevice(db, 'laptop');
  const rateBeach = () =>
    sendNotes(db, laptop, [
      makeNote(
        laptop,
        {
          file: {
            afterOwnNote: null,
            contentFingerprint: null,
            fileIdHint: null,
            modifiedTimeMs: beachStat.mtimeMs,
            path: 'Trips/beach.jpg',
            sizeBytes: beachStat.size,
          },
          kind: 'rate-file',
          rating: 4,
        },
        { counter: 0, wallTimeMs: NOW_MS },
      ),
    ]);

  return {
    apply: async () => {
      notes.applier.wake();
      await notes.applier.whenIdle();
    },
    countResults: () => resultsOf(db, laptop).length,
    folderNow: readIdentity,
    move,
    notes,
    rateBeach,
    root,
    runtime,
  };
}

test('refuses a folder without the library’s files, and goes on where it was', async () => {
  const { apply, countResults, folderNow, move, rateBeach, root } = await openLibraryToMove();

  expect(await move(await makeTempFolder())).toMatch(/“Trips\/beach.jpg” isn’t there/u);
  expect(folderNow().libraryRootPath).toBe(root);
  rateBeach();
  await apply();
  expect(countResults()).toBe(1);
});

test('moves to a whole copy as the same library, and holds edits until it is opened', async () => {
  const { apply, countResults, folderNow, move, rateBeach, root, runtime } =
    await openLibraryToMove();
  const copy = await makeTempFolder();
  await cp(root, copy, { preserveTimestamps: true, recursive: true });

  expect(await move(copy)).toBeNull();
  expect(folderNow()).toMatchObject({ libraryId: runtime.libraryId, libraryRootPath: copy });
  // Applied now, the edit would only reach the folder the library left.
  rateBeach();
  await apply();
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
