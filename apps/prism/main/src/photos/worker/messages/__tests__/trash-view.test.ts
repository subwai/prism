import { WorkerBackend } from '#photos/worker/messages/backend';
import { LibraryViews } from '#photos/worker/views/library-views';
import { PhotoLibrary } from '@prism/library';
import { thumbnailCache } from '@prism/media';
import { defaultTrashChoices, emptyFilter, type ViewState } from '@prism/shared';
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';

async function library(files: string[]) {
  const root = await mkdtemp(path.join(tmpdir(), 'photo-trash-view-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  if (process.platform === 'linux') {
    // The home Trash, here, rather than the one of whoever runs the tests.
    vi.stubEnv('XDG_DATA_HOME', path.join(root, '.data'));
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
  }
  for (const file of files) {
    await mkdir(path.join(root, path.dirname(file)), { recursive: true });
    await writeFile(path.join(root, file), file);
  }
  const opened = PhotoLibrary.open(await realpath(root));
  onTestFinished(() => opened.close());
  return opened;
}

async function filesOf(photos: PhotoLibrary) {
  const found = await readdir(photos.root, { recursive: true, withFileTypes: true });
  return found
    .filter((entry) => entry.isFile() && !entry.parentPath.includes('.data'))
    .map((entry) => path.relative(photos.root, path.join(entry.parentPath, entry.name)))
    .toSorted();
}

test('a window runs the plan of the version it was shown, and can undo the run once', async () => {
  const photos = await library(['Trips/beach.jpg', 'clip.mov']);
  const views = new LibraryViews(photos);
  const backend = new WorkerBackend({
    cache: thumbnailCache(path.join(photos.root, '.data', 'cache')),
    library: photos,
    views,
  });
  const states = new Map<string, ViewState>();
  views.onNewVersion((state) => states.set(state.viewId, state));
  const opened = await views.open({
    descending: false,
    directoryId: '.',
    filter: { ...emptyFilter(), format: ['Video'] },
    recursive: true,
    search: '',
    show: 'all',
    sort: 'name',
    suggesting: false,
  });
  await vi.waitFor(() => expect(states.get(opened.viewId)?.loading ?? true).toBe(false));
  const { version } = states.get(opened.viewId) ?? opened;

  await expect(
    backend.trashView(opened.viewId, version + 1, defaultTrashChoices(), 'system'),
  ).rejects.toThrow('The folder changed since this was planned. Review it again.');
  // Nowhere but where the person was told, such as deleting for good off a share.
  await expect(
    backend.trashView(opened.viewId, version, defaultTrashChoices(), 'delete'),
  ).rejects.toThrow('Where these go changed since this was planned. Review it again.');
  expect(await filesOf(photos)).toEqual(['Trips/beach.jpg', 'clip.mov']);
  const ran = await backend.trashView(opened.viewId, version, defaultTrashChoices(), 'system');
  onTestFinished(async () => {
    if (ran.runId) {
      await backend.undoTrash(ran.runId).catch(() => null);
    }
  });

  expect(ran).toMatchObject({ destination: 'system', moved: 0, skipped: 0, trashed: 1 });
  expect(await filesOf(photos)).toEqual(['Trips/beach.jpg']);
  await expect(backend.undoTrash(ran.runId ?? '')).resolves.toEqual({ renamed: [], restored: 1 });
  expect(await filesOf(photos)).toEqual(['Trips/beach.jpg', 'clip.mov']);
  await expect(backend.undoTrash(ran.runId ?? '')).rejects.toThrow('That can no longer be undone.');
});
