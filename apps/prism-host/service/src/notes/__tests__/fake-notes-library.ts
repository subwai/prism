import type { NotesLibrary } from '#notes/applying/notes-library';

export type FakeNotesLibrary = NotesLibrary & {
  seedFile: (entryPath: string, sizeBytes?: number, modifiedTimeMs?: number) => void;
};

/** Tiny in-memory `NotesLibrary` fake for testing note routes and applier logic without disk I/O. */
export function makeFakeNotesLibrary(): FakeNotesLibrary {
  const files = new Map<string, { modifiedTimeMs: number; sizeBytes: number }>();
  let changeNumber = 0;

  return {
    catalogChange: () => {
      changeNumber += 1;
      return Promise.resolve({ changeNumber, epoch: 'epoch-1' });
    },
    changeKeyword: () => Promise.resolve([]),
    checkOnline: () => Promise.resolve(true),
    countFilesInside: () => 0,
    countInside: () => 0,
    fileAdd: () => Promise.resolve({ kind: 'not-uploaded' }),
    filesInTrash: () => Promise.resolve([]),
    look: (entryPath) => {
      const found = files.get(entryPath);
      return Promise.resolve(found ? { kind: 'file', ...found } : null);
    },
    namesIn: () => Promise.resolve([]),
    onBackOnline: () => () => {
      // No-op listener unsubscribe in fake library.
    },
    planTrash: () =>
      Promise.resolve({
        groups: [],
        moves: [],
        targets: [],
        totalBytes: 0,
        totalCount: 0,
      } as never),
    rate: () => Promise.resolve([]),
    rename: (from, newName) => {
      const entry = files.get(from);
      if (entry) {
        files.delete(from);
        const dir = from.includes('/') ? `${from.slice(0, from.lastIndexOf('/'))}/` : '';
        files.set(`${dir}${newName}`, entry);
      }
      return Promise.resolve();
    },
    runTrash: () =>
      Promise.resolve({
        movedOut: [],
        summary: {
          destination: 'prism',
          moved: 0,
          movedOut: 0,
          runId: 'fake-run',
          skipped: 0,
          trashed: 0,
        },
        trashed: [],
      }),
    seedFile: (entryPath, sizeBytes = 64, modifiedTimeMs = 1000) => {
      files.set(entryPath, { modifiedTimeMs, sizeBytes });
    },
  };
}
