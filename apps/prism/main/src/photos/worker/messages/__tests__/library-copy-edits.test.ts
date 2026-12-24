import { WorkerBackend } from '#photos/worker/messages/backend';
import { LibraryViews } from '#photos/worker/views/library-views';
import { PhotoLibrary, putLibraryCopyNote, removeLibraryCopyNote } from '@prism/library';
import { thumbnailCache } from '@prism/media';
import { defaultTrashChoices, LIBRARY_COPY_REASON } from '@prism/shared';
import { mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

test('a folder that is only a copy of a library takes no edits, even before the window hears', async () => {
  const made = await mkdtemp(path.join(tmpdir(), 'library-copy-edits-'));
  const folder = await realpath(made);
  onTestFinished(() => rm(folder, { force: true, recursive: true }));
  await writeFile(path.join(folder, 'beach.jpg'), 'beach');
  const library = PhotoLibrary.open(folder);
  onTestFinished(() => library.close());
  const backend = new WorkerBackend({
    cache: thumbnailCache(folder),
    library,
    views: new LibraryViews(library),
  });
  // The library's own check hasn't looked since, so the window still offers edits.
  await putLibraryCopyNote(folder);
  const before = await readdir(folder);

  const edits = [
    () => backend.rate('beach.jpg', 5),
    () => backend.rename('beach.jpg', 'sea.jpg'),
    () => backend.trashView('view', 1, defaultTrashChoices(), 'system'),
    () => backend.undoTrash('run'),
    () => backend.putBackTrashBatch('batch'),
    () => backend.deleteTrashBatch('batch'),
    () => backend.emptyPrismTrash(),
  ];
  for (const edit of edits) {
    // oxlint-disable-next-line no-await-in-loop -- one at a time, as a person makes them
    await expect(edit()).rejects.toThrow(LIBRARY_COPY_REASON);
  }
  expect(await readdir(folder)).toEqual(before);

  await removeLibraryCopyNote(folder);
  await backend.rename('beach.jpg', 'sea.jpg');
  expect(await readdir(folder)).toContain('sea.jpg');
});
