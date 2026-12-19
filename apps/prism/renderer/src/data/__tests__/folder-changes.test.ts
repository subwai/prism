import { folderSpec } from '#data/urls';
import {
  changed,
  child,
  fixture,
  photo,
  removed,
  sendStaleEntries,
  sendThumbnail,
  sendUpdate,
} from './fixtures.ts';
import type { PhotoEntry } from '@prism/shared';
import { expect, test, vi } from 'vitest';

test('a rewritten file has its thumbnail sent again, and gets a new original URL', async () => {
  const { api, library } = fixture();
  library.markEntryOnScreen(photo.id);
  sendThumbnail(api, { entryId: photo.id, status: 'ready', url: 'media://thumbnail/a' });
  const video = { ...photo, kind: 'video' as const };
  const before = await library.queries.fetchQuery(library.originalQuery(video));
  // The worker sends stale entries as soon as it notices, ahead of the update.
  sendStaleEntries(api, [photo.id]);
  expect(library.media.thumbnailResult(photo.id)).toBeUndefined();
  const after = await library.queries.fetchQuery(library.originalQuery(video));
  expect(after).not.toBe(before);
  expect(after).toBe('media://original/photo.jpg?v=1');
});

test("changes read a folder's state again, which shows as it was until then", async () => {
  const added: PhotoEntry = { id: 'new.jpg', kind: 'image', name: 'new.jpg', parentId: '.' };
  const { api, library } = fixture();
  await library.folderState('.');
  const gone = { error: 'ENOENT', missing: true, read: false };
  api.getFolderState.mockResolvedValueOnce(gone);
  const { lost } = library.applyChanges({ changed: [changed(added)], everything: false });
  expect(lost).toBe(false);
  const { queryKey } = library.folderStateQuery('.');
  expect(library.queries.getQueryData(queryKey)).toMatchObject({ missing: false });
  await expect(library.folderState('.')).resolves.toEqual(gone);
  expect(api.getFolderState).toHaveBeenCalledTimes(2);
});

test('only losing the open folder, or too many changes to list, reads the view again', async () => {
  const trips: PhotoEntry = { ...child, id: 'Trips', name: 'Trips' };
  const { library } = fixture([trips]);
  await library.tree.readOnce();
  await library.openGallery(folderSpec('Trips'));
  expect(library.applyChanges({ changed: [removed(photo)], everything: false }).lost).toBe(false);
  expect(library.applyChanges({ changed: [removed(trips)], everything: false }).lost).toBe(true);
  expect(library.applyChanges({ changed: [], everything: true }).lost).toBe(true);
});

test('an update marks what changed stale before its views take the versions that hold it', async () => {
  const added: PhotoEntry = { id: 'new.jpg', kind: 'image', name: 'new.jpg', parentId: '.' };
  const { api, library } = fixture([photo]);
  await library.folderState('.');
  const view = await library.openGallery(folderSpec('.'));
  const seen: (boolean | undefined)[] = [];
  view.subscribe(() => {
    seen.push(library.queries.getQueryState(library.folderStateQuery('.').queryKey)?.isInvalidated);
  });
  sendUpdate(api, {
    changes: { changed: [changed(added)], everything: false },
    views: [{ ...view.getSnapshot(), count: 2, version: 2 }],
  });
  expect(seen).toEqual([true]);
  library.dispose();
});

test('an update that loses the open folder says so, for the router to read it again', () => {
  const trips: PhotoEntry = { ...child, id: 'Trips', name: 'Trips' };
  const { api, library } = fixture();
  library.openGallery(folderSpec(trips.id)).catch(() => null);
  const lost = vi.fn();
  library.onLost(lost);
  sendUpdate(api, { changes: { changed: [removed(photo)], everything: false }, views: [] });
  expect(lost).not.toHaveBeenCalled();
  sendUpdate(api, { changes: { changed: [], everything: true }, views: [] });
  expect(lost).toHaveBeenCalledOnce();
});

test('a change reads again the state and entry of what changed and of the folders holding it, and no others', async () => {
  const { api, library } = fixture();
  const folders = ['.', 'Trips', 'Trips/Beach', 'Work'];
  for (const id of folders) {
    await library.folderState(id);
    await library.queries.fetchQuery(library.entryQuery(id));
  }
  api.getFolderState.mockClear();
  api.getEntry.mockClear();
  const added: PhotoEntry = {
    id: 'Trips/Beach/new.jpg',
    kind: 'image',
    name: 'new.jpg',
    parentId: 'Trips/Beach',
  };
  await library.applyChanges({ changed: [changed(added)], everything: false }).read;
  for (const id of folders) {
    await library.folderState(id);
    await library.queries.fetchQuery(library.entryQuery(id));
  }
  const holding = ['.', 'Trips', 'Trips/Beach'];
  expect(api.getFolderState.mock.calls.map(([id]) => id).toSorted()).toEqual(holding);
  expect(api.getEntry.mock.calls.map(([id]) => id).toSorted()).toEqual(holding);
});

test('folders whose subfolders the worker says changed have their state and the tree read again', async () => {
  const { api, library } = fixture();
  for (const id of ['.', 'Work']) {
    await library.folderState(id);
  }
  api.getFolderState.mockClear();
  api.listSubfolders.mockClear();
  sendUpdate(api, { changes: null, folders: ['Work'], views: [] });
  for (const id of ['.', 'Work']) {
    await library.folderState(id);
  }
  expect(api.getFolderState.mock.calls).toEqual([['Work']]);
  expect(api.listSubfolders).toHaveBeenCalledWith(['Work']);
});
