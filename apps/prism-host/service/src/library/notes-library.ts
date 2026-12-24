import type { CatalogLookupConnection } from '#database/open';
import type { FoundEntry, NotesLibrary, TrashedFile } from '#notes/applying/notes-library';
import type { HostUploads } from '#notes/uploads/host-uploads';
import type { ChangedByteRange } from '#operations/pending-change';
import { countCatalogEntriesInside, countCatalogFilesInside } from '#repositories/catalog-entries';
import {
  batchFoldersIn,
  libraryTrashOf,
  type PhotoLibrary,
  rateEntryWithRanges,
  renameEntry,
  trashService,
  writeRatingIntoFile,
} from '@prism/library';
import {
  type ByteRange,
  changeVideoKeywordInOpenFile,
  type PackedThumbnailStore,
  PRISM_TRASH,
} from '@prism/media';
import {
  emptyFilter,
  joinEntryId,
  nameOf,
  parentIdOf,
  type TrashChoices,
  type TrashPlan,
  type ViewSpec,
} from '@prism/shared';
import { fileOfEntry } from '@prism/shared/entry-files';
import type { TrashScope } from '@prism/sync';
import { lstat, readdir } from 'node:fs/promises';
// Named so, as `path` names a library path throughout this module.
import nodePath from 'node:path';

/** The parts of a primary host's library runtime the note applier works through. */
interface NotesSources {
  library: PhotoLibrary;
  /** The read-only catalog connection, for counts that never wait for the writer. */
  lookupDb: CatalogLookupConnection;
  packedStore: PackedThumbnailStore;
  uploads: HostUploads;
  /** Tells clients the catalog changed; see `CatalogChangeNotifier`. */
  onCatalogChanged: () => void;
}

/** What the note applier needs of a primary host's library. */
export function notesLibraryOf(sources: NotesSources): NotesLibrary {
  const { library, lookupDb, packedStore, uploads, onCatalogChanged } = sources;
  const trash = trashService(library);
  const checkOnline = async () => (await library.share.check()) === 'online';
  return {
    catalogChange: async () => {
      await library.catalog.committed();
      const meta = await library.catalog.call('catalogMeta');
      if (!meta) {
        throw new Error('The host catalog has no epoch yet.');
      }
      onCatalogChanged();
      return { changeNumber: meta.changeNumber, epoch: meta.epoch };
    },
    changeKeyword: async (path, change) => {
      const file = fileOfEntry(library.root, path);
      const written = await library.writer.withWriteLock(file, async (opened) => {
        const result = await changeVideoKeywordInOpenFile({ ...opened, change, name: file });
        return { changed: result.changed, value: result.changedRanges };
      });
      if (written.kind === 'busy') {
        throw new Error('Another app is writing it. Try again in a moment.');
      }
      if (!isInPrismTrash(path)) {
        await library.describeChanges([{ id: path, parentId: parentIdOf(path) }]);
      }
      return toChangedByteRanges(written.value);
    },
    checkOnline,
    countFilesInside: (folderId) => countCatalogFilesInside(lookupDb, folderId),
    countInside: (folderId, limit) => countCatalogEntriesInside(lookupDb, { folderId, limit }),
    fileAdd: (add) => uploads.filer.file(add),
    filesInTrash: (path) => findFilesInTrash(library.root, path),
    look: (path) => look(fileOfEntry(library.root, path)),
    namesIn: (folderPath) => readdir(fileOfEntry(library.root, folderPath)),
    onBackOnline: (listener) =>
      library.share.onChange((state) => {
        if (state === 'online') {
          listener();
        }
      }),
    planTrash: (scope) =>
      library.catalog.call('scopeTrashPlan', viewSpecOf(scope), trashChoicesOf(scope)),
    rate: async (path, rating) => {
      if (isInPrismTrash(path)) {
        const file = fileOfEntry(library.root, path);
        const written = await writeRatingIntoFile({ file, stars: rating, writer: library.writer });
        return toChangedByteRanges(written.changedRanges);
      }
      const { changedRanges } = await rateEntryWithRanges({
        carryThumbnail: async ({ from, to }) => {
          const bytes = await packedStore.get(from);
          if (bytes) {
            await packedStore.put(to, bytes);
          }
        },
        entryId: path,
        library,
        stars: rating,
      });
      return toChangedByteRanges(changedRanges);
    },
    rename: async (path, newName) => {
      await renameEntry(library, path, newName);
    },
    runTrash: async (plan, scope) => {
      const summary = await trash.trashPlan({
        plan,
        to: 'prism',
        view: {
          directoryId: scope.folderPath,
          filter: viewSpecOf(scope).filter,
          search: scope.search,
        },
      });
      // The catalog takes in at once what the run moved, rather than when the watcher reports it,
      // so the note's result names a change that holds it.
      await library.describeChanges(
        pathsMovedBy(plan).map((id) => ({ id, parentId: parentIdOf(id) })),
      );
      const run = summary.runId === null ? null : trash.runOf(summary.runId);
      return {
        movedOut: run?.moved ?? [],
        summary,
        trashed: (run?.trashed ?? []).map(({ id, landed }) => ({
          from: id,
          trashPath: libraryPathOf(library.root, landed),
        })),
      };
    },
  };
}

/** Whether `path` is in Prism's Trash, which the catalog leaves out, so an edit is only of the file. */
function isInPrismTrash(path: string): boolean {
  return path.startsWith(`${PRISM_TRASH}/`);
}

/** The files in the Trash that were at `path`: a batch keeps each at the path it had in the library. */
async function findFilesInTrash(root: string, path: string): Promise<TrashedFile[]> {
  const batches = await batchFoldersIn(libraryTrashOf(root).trash);
  const looks = await Promise.all(
    batches.map(async (batch) => {
      const file = fileOfEntry(batch, path);
      const found = await look(file);
      return found?.kind === 'file' ? [{ ...found, trashPath: libraryPathOf(root, file) }] : [];
    }),
  );
  return looks.flat();
}

/** Converts `@prism/file-tags` byte ranges (`position`) to operation-log ranges (`offset`). */
function toChangedByteRanges(ranges: readonly ByteRange[] | null): ChangedByteRange[] | null {
  return ranges ? ranges.map(({ length, position }) => ({ length, offset: position })) : null;
}

/** The entries a Trash plan moves: those it sends to the Trash, and those it moves out first. */
function pathsMovedBy(plan: TrashPlan): string[] {
  return [
    ...plan.targets,
    ...plan.moves.flatMap((move) => [move.id, joinEntryId(move.to, nameOf(move.id))]),
  ];
}

/** The library path of `file`, a full path inside the library's root, with `/` between names. */
function libraryPathOf(root: string, file: string): string {
  return nodePath.relative(root, file).split(nodePath.sep).join('/');
}

/** What is at `file` now: a file or a folder, but never what a link points at. */
async function look(file: string): Promise<FoundEntry | null> {
  const stats = await lstat(file).catch(() => null);
  if (stats?.isDirectory()) {
    return { kind: 'folder' };
  }
  if (stats?.isFile()) {
    return { kind: 'file', modifiedTimeMs: stats.mtimeMs, sizeBytes: stats.size };
  }
  return null;
}

/**
 * The view a Trash note's scope covers, as the Trash dialog planned it: everything the folder
 * shows, by its search and filters, at the depth the note names.
 */
function viewSpecOf(scope: TrashScope): ViewSpec {
  return {
    descending: false,
    directoryId: scope.folderPath,
    filter: { ...emptyFilter(), ...scope.filter },
    recursive: scope.depth === 'deep',
    search: scope.search,
    show: 'all',
    sort: 'name',
    suggesting: false,
  };
}

/** The Trash dialog's choices a note's scope carries. */
function trashChoicesOf(scope: TrashScope): TrashChoices {
  return { decisions: scope.decisions, defaults: scope.defaults, depth: scope.depth };
}
