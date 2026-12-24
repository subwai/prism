import { closeHostDatabase, openHostDatabase } from '#database/open';
import { makeFakeNotesLibrary } from '#notes/__tests__/fake-notes-library';
import { makeNote, pairDevice, resultsOf, sendNotes } from '#notes/__tests__/test-notes';
import type { NotesLibrary } from '#notes/applying/notes-library';
import { HostNotes } from '#notes/host-notes';
import type { AddToFile, FilingResult } from '#notes/uploads/upload-filer';
import { defaultTrashChoices, emptyFilter, type Rating } from '@prism/shared';
import { hashTrashPlan } from '@prism/sync';
import { describe, expect, it, onTestFinished } from 'vitest';

const TRASH_DEFAULTS = defaultTrashChoices().defaults;
const NOW_MS = 1_700_000_000_000;

interface FakeFileRecord {
  modifiedTimeMs: number;
  rating: Rating | null;
  sizeBytes: number;
}

function openInMemoryApplier(
  initialFiles: Record<string, { modifiedTimeMs?: number; sizeBytes?: number }>,
  options: {
    fileAdd?: (add: AddToFile) => Promise<FilingResult>;
    planTrashEntries?: string[];
  } = {},
) {
  const hostDb = openHostDatabase(':memory:');
  const files = new Map<string, FakeFileRecord>(
    Object.entries(initialFiles).map(([entryPath, meta]) => [
      entryPath,
      {
        modifiedTimeMs: meta.modifiedTimeMs ?? 1000,
        rating: null,
        sizeBytes: meta.sizeBytes ?? 2048,
      },
    ]),
  );
  let changeNumber = 0;
  const baseLibrary = makeFakeNotesLibrary();
  const library: NotesLibrary = {
    ...baseLibrary,
    catalogChange: () => {
      changeNumber += 1;
      return Promise.resolve({ changeNumber, epoch: 'epoch-1' });
    },
    fileAdd: options.fileAdd ?? (() => Promise.resolve({ kind: 'not-uploaded' })),
    look: (entryPath) => {
      const found = files.get(entryPath);
      return Promise.resolve(
        found
          ? { kind: 'file', modifiedTimeMs: found.modifiedTimeMs, sizeBytes: found.sizeBytes }
          : null,
      );
    },
    namesIn: (folderPath) => {
      const prefix = folderPath === '' || folderPath === '.' ? '' : `${folderPath}/`;
      const names = [...files.keys()]
        .filter((key) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
        .map((key) => key.slice(prefix.length));
      return Promise.resolve(names);
    },
    planTrash: () =>
      Promise.resolve({
        groups: [],
        moves: [],
        targets: options.planTrashEntries ?? [],
        totalBytes: 0,
        totalCount: (options.planTrashEntries ?? []).length,
      } as never),
    rate: (entryPath, rating) => {
      const found = files.get(entryPath);
      if (found) {
        found.rating = rating;
        found.modifiedTimeMs += 10;
      }
      return Promise.resolve([]);
    },
    rename: (from, newName) => {
      const found = files.get(from);
      if (found) {
        files.delete(from);
        const dir = from.includes('/') ? `${from.slice(0, from.lastIndexOf('/'))}/` : '';
        files.set(`${dir}${newName}`, found);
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
  });
  onTestFinished(async () => {
    await notes.close();
    closeHostDatabase(hostDb);
  });

  const identityOf = (entryPath: string) => {
    const found = files.get(entryPath);
    if (!found) {
      throw new Error(`Missing test file ${entryPath}`);
    }
    return {
      afterOwnNote: null,
      contentFingerprint: null,
      fileIdHint: null,
      modifiedTimeMs: found.modifiedTimeMs,
      path: entryPath,
      sizeBytes: found.sizeBytes,
    };
  };

  return {
    apply: async () => {
      notes.applier.wake();
      await notes.applier.whenIdle();
    },
    files,
    hostDb,
    identityOf,
    notes,
  };
}

describe('the note applier', () => {
  it('files an add once its upload is in, and holds it until then', async () => {
    let uploaded = false;
    const { apply, hostDb, notes } = openInMemoryApplier(
      { 'Trips/a.jpg': {} },
      {
        fileAdd: (add) => {
          if (!uploaded) {
            return Promise.resolve({ kind: 'not-uploaded' });
          }
          return Promise.resolve({
            change: { changeNumber: 2, epoch: 'epoch-1' },
            entry: 2,
            kind: 'filed',
            path: `${add.folderPath}/${add.fileName}`,
            state: { contentHash: add.contentHash, modifiedTimeMs: 2000, sizeBytes: add.sizeBytes },
          });
        },
      },
    );
    const phone = pairDevice(hostDb, 'phone');
    const upload = { contentHash: `sha256:${'a'.repeat(64)}`, sizeBytes: 50_000 };
    sendNotes(hostDb, phone, [
      makeNote(
        phone,
        { ...upload, fileName: 'new.bin', folderPath: 'Trips', kind: 'add-file' },
        { counter: 0, wallTimeMs: NOW_MS },
      ),
    ]);

    await apply();
    expect(notes.applier.waitOf('phone')).toMatchObject({ kind: 'waiting-for-upload' });
    expect(resultsOf(hostDb, phone)).toEqual([]);

    uploaded = true;
    await apply();

    const [result] = resultsOf(hostDb, phone);
    expect(result?.outcome).toMatchObject({ kind: 'filed', path: 'Trips/new.bin' });
    expect(notes.applier.waitOf('phone')).toEqual({ kind: 'nothing-waiting' });
  });

  it('merges two devices’ ratings of one photo by clock, whatever order they arrive in', async () => {
    const { apply, files, hostDb, identityOf } = openInMemoryApplier({ 'beach.jpg': {} });
    const laptop = pairDevice(hostDb, 'laptop');
    const desktop = pairDevice(hostDb, 'desktop');
    const saw = identityOf('beach.jpg');

    // The desktop rated it later, but its note arrives first.
    sendNotes(hostDb, desktop, [
      makeNote(
        desktop,
        { file: saw, kind: 'rate-file', rating: 2 },
        { counter: 0, wallTimeMs: NOW_MS },
      ),
    ]);
    await apply();
    sendNotes(hostDb, laptop, [
      makeNote(
        laptop,
        { file: saw, kind: 'rate-file', rating: 5 },
        { counter: 0, wallTimeMs: NOW_MS - 60_000 },
      ),
    ]);
    await apply();

    expect(resultsOf(hostDb, desktop)[0]?.outcome).toEqual({ kind: 'applied' });
    expect(resultsOf(hostDb, laptop)[0]?.outcome).toEqual({
      kind: 'superseded',
      laterDeviceId: 'desktop',
    });
    expect(files.get('beach.jpg')?.rating).toBe(2);
  });

  it('sets aside a note about a file changed outside Prism, or gone', async () => {
    const { apply, files, hostDb, identityOf } = openInMemoryApplier({
      'a.jpg': { sizeBytes: 2048 },
      'b.jpg': { sizeBytes: 2048 },
    });
    const laptop = pairDevice(hostDb, 'laptop');
    const sawA = identityOf('a.jpg');
    const sawB = identityOf('b.jpg');
    files.set('a.jpg', { modifiedTimeMs: 9999, rating: null, sizeBytes: 1234 });

    sendNotes(hostDb, laptop, [
      makeNote(
        laptop,
        { file: sawA, kind: 'rate-file', rating: 3 },
        { counter: 0, wallTimeMs: NOW_MS },
      ),
      makeNote(
        laptop,
        { file: { ...sawB, path: 'gone.jpg' }, kind: 'rate-file', rating: 3 },
        { counter: 1, wallTimeMs: NOW_MS },
      ),
      makeNote(
        laptop,
        { file: sawB, kind: 'rate-file', rating: 1 },
        { counter: 2, wallTimeMs: NOW_MS },
      ),
    ]);
    await apply();

    expect(resultsOf(hostDb, laptop).map(({ outcome }) => outcome)).toEqual([
      expect.objectContaining({ kind: 'set-aside', reason: 'changed-outside' }),
      expect.objectContaining({ kind: 'set-aside', reason: 'missing' }),
      { kind: 'applied' },
    ]);
  });

  it('renames to a free name when the one asked for is taken', async () => {
    const { apply, files, hostDb, identityOf } = openInMemoryApplier({
      'Beach.jpg': {},
      'IMG_1.jpg': {},
    });
    const laptop = pairDevice(hostDb, 'laptop');
    sendNotes(hostDb, laptop, [
      makeNote(
        laptop,
        { file: identityOf('IMG_1.jpg'), kind: 'rename-file', newName: 'beach.jpg' },
        { counter: 0, wallTimeMs: NOW_MS },
      ),
    ]);
    await apply();

    expect([...files.keys()].toSorted()).toEqual(['Beach.jpg', 'beach (2).jpg']);
  });

  it('sets aside a Trash note whose scope covers other files now', async () => {
    const { apply, files, hostDb, identityOf } = openInMemoryApplier(
      {
        'Trips/old-1.jpg': {},
        'Trips/old-2.jpg': {},
      },
      { planTrashEntries: ['Trips/old-1.jpg', 'Trips/old-2.jpg'] },
    );
    const laptop = pairDevice(hostDb, 'laptop');
    const planned = identityOf('Trips/old-1.jpg');
    sendNotes(hostDb, laptop, [
      makeNote(
        laptop,
        {
          kind: 'trash',
          planHash: hashTrashPlan([planned.path]),
          plannedEntries: [planned],
          scope: {
            decisions: {},
            defaults: TRASH_DEFAULTS,
            depth: 'direct',
            filter: emptyFilter(),
            folderPath: 'Trips',
            search: 'old',
          },
        },
        { counter: 0, wallTimeMs: NOW_MS },
      ),
    ]);
    await apply();

    expect(resultsOf(hostDb, laptop)[0]?.outcome).toMatchObject({
      kind: 'set-aside',
      reason: 'plan-changed',
    });
    expect([...files.keys()].toSorted()).toEqual(['Trips/old-1.jpg', 'Trips/old-2.jpg']);
  });
});
