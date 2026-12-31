import {
  applyNotes,
  MEDIA,
  openPrimaryLibrary,
  TEST_HOST_KEY,
} from '#notes/__tests__/primary-library';
import { identityOf, makeNote, pairDevice, sendNotes } from '#notes/__tests__/test-notes';
import { keepTestPrimaryRecord, readLoggedEntries } from '#operations/__tests__/test-operations';
import { defaultTrashChoices } from '@prism/shared';
import { hashTrashPlan, type NoteEdit } from '@prism/sync';
import { readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, test, vi } from 'vitest';

// Photos whose Lightroom edits are in an `.xmp` file beside them, which mirrors hear of only from
// the operation log.

const EDITS = Buffer.from('edits');
/** A sidecar as the log's entries describe it. */
const EDITS_TARGET = { file: { sizeBytes: EDITS.length }, kind: 'file' };

/** A primary's library with `names`, each `.xmp` of them holding edits and the rest a photo. */
async function openLibraryOf(names: string[]) {
  const { hostDb, notes, root } = await openPrimaryLibrary(
    Object.fromEntries(names.map((name) => [name, name.endsWith('.xmp') ? EDITS : MEDIA.photo])),
    { outsideQuietTimeMs: 80 },
  );
  const laptop = pairDevice(hostDb, 'laptop');
  keepTestPrimaryRecord(hostDb, { hostKey: TEST_HOST_KEY, owner: laptop });
  return {
    apply: async (edit: NoteEdit) => {
      sendNotes(hostDb, laptop, [makeNote(laptop, edit)]);
      await applyNotes(notes);
    },
    logged: () => readLoggedEntries(hostDb),
    names: async () => (await readdir(root)).filter((name) => !name.startsWith('.')).toSorted(),
    root,
  };
}

test('a rename takes the sidecar along, to a name free for both, and logs both moves', async () => {
  const { apply, logged, names, root } = await openLibraryOf(['a.jpg', 'a.xmp', 'b.xmp']);

  await apply({
    file: await identityOf(root, 'a.jpg'),
    kind: 'rename-file',
    newName: 'b.jpg',
  });

  expect(await names()).toEqual(['b (2).jpg', 'b (2).xmp', 'b.xmp']);
  expect(logged()).toMatchObject([
    { change: { fromPath: 'a.jpg', kind: 'move', toPath: 'b (2).jpg' }, source: 'prism' },
    {
      change: { fromPath: 'a.xmp', kind: 'move', target: EDITS_TARGET, toPath: 'b (2).xmp' },
      source: 'prism',
    },
  ]);
});

test('a photo goes to the Trash with its sidecar, and logs both', async () => {
  const { apply, logged, names, root } = await openLibraryOf(['a.jpg', 'a.jpg.xmp']);
  const photo = await identityOf(root, 'a.jpg');

  await apply({
    kind: 'trash',
    planHash: hashTrashPlan(['a.jpg']),
    plannedEntries: [photo],
    scope: {
      decisions: {},
      defaults: defaultTrashChoices().defaults,
      depth: 'direct',
      filter: {},
      folderPath: '.',
      search: '',
    },
  });

  expect(await names()).toEqual([]);
  expect(logged()).toMatchObject([
    {
      change: {
        fromPath: 'a.jpg',
        kind: 'trash',
        trashPath: expect.stringMatching(/^\.prism-trash\/.+\/a\.jpg$/u),
      },
      source: 'prism',
    },
    {
      change: {
        fromPath: 'a.jpg.xmp',
        kind: 'trash',
        target: EDITS_TARGET,
        trashPath: expect.stringMatching(/^\.prism-trash\/.+\/a\.jpg\.xmp$/u),
      },
      source: 'prism',
    },
  ]);
});

test('a sidecar Lightroom adds, changes and deletes is logged as an outside change', async () => {
  const { logged, root } = await openLibraryOf(['a.jpg']);
  const sidecar = path.join(root, 'a.xmp');
  const waitForLogged = (count: number) =>
    vi.waitFor(
      () => {
        expect(logged()).toHaveLength(count);
      },
      { interval: 20, timeout: 10_000 },
    );

  // The system's file watching takes a moment to start.
  await sleep(150);
  await writeFile(sidecar, EDITS);
  await waitForLogged(1);
  await writeFile(sidecar, 'other edits');
  await waitForLogged(2);
  await rm(sidecar);
  await waitForLogged(3);

  expect(logged()).toMatchObject([
    { change: { kind: 'add-file', path: 'a.xmp' }, source: 'outside' },
    { change: { kind: 'change-file', path: 'a.xmp' }, source: 'outside' },
    { change: { kind: 'delete', path: 'a.xmp', target: { kind: 'file' } }, source: 'outside' },
  ]);
}, 20_000);
