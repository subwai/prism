import { folderSpec } from '#data/urls';
import { changed, child, fixture, photo, removed, sendViewState } from './fixtures.ts';
import type { PhotoEntry, ReadError } from '@prism/shared';
import { QueryObserver } from '@tanstack/react-query';
import { afterEach, expect, test, vi } from 'vitest';

afterEach(() => {
  vi.restoreAllMocks();
});

const beach: PhotoEntry = { id: 'beach.jpg', kind: 'image', name: 'beach.jpg', parentId: '.' };

test('a view reads only the rows asked for', async () => {
  const { api, library } = fixture([photo, child, beach]);
  const view = await library.openGallery(folderSpec('.'));
  expect(view.getSnapshot()).toMatchObject({ count: 3, loading: false });
  expect(api.viewRows).not.toHaveBeenCalled();
  await expect(view.entries(0, 2)).resolves.toEqual([child, beach]);
  await expect(view.entry(2)).resolves.toEqual(photo);
  // One page holds them all, read once.
  expect(api.viewRows).toHaveBeenCalledOnce();
  library.dispose();
});

test('going back to a view shows the one kept, and the oldest is let go past a few', async () => {
  const { api, library } = fixture([photo]);
  const grid = await library.openGallery(folderSpec('.'));
  await expect(library.openGallery(folderSpec('.'))).resolves.toBe(grid);
  expect(api.openView).toHaveBeenCalledOnce();
  for (const search of ['b', 'be', 'bea', 'beac', 'beach', 'beach!']) {
    await library.openGallery({ ...folderSpec('.'), search });
  }
  await vi.waitFor(() => expect(api.closeView).toHaveBeenCalledWith(grid.viewId), { interval: 1 });
  await expect(library.openGallery(folderSpec('.'))).resolves.not.toBe(grid);
  library.dispose();
});

test('a view whose folder could not be read is opened again', async () => {
  const { api, library } = fixture([photo]);
  const failed = await library.openGallery(folderSpec('.'));
  sendViewState(api, { ...failed.getSnapshot(), error: 'Disk disconnected', loading: false });
  await expect(library.openGallery(folderSpec('.'))).resolves.not.toBe(failed);
  expect(api.closeView).toHaveBeenCalledWith(failed.viewId);
  library.dispose();
});

test('a new version reads again the rows on screen, which show meanwhile', async () => {
  const { api, library } = fixture([photo]);
  const view = await library.openGallery(folderSpec('.'));
  // As a page on screen is, asked again at each version the view renders.
  const observer = new QueryObserver(
    library.queries,
    view.pageQuery(0, view.getSnapshot().version),
  );
  const unsubscribe = observer.subscribe(() => null);
  await vi.waitFor(() => expect(view.peek(0)).toEqual(photo), { interval: 1 });
  const read = Promise.withResolvers<PhotoEntry[]>();
  api.viewRows.mockReturnValueOnce(read.promise);
  sendViewState(api, { ...view.getSnapshot(), count: 2, version: 2 });
  observer.setOptions(view.pageQuery(0, view.getSnapshot().version));
  expect(view.getSnapshot().count).toBe(2);
  expect(observer.getCurrentResult()).toMatchObject({
    data: { rows: [photo], version: 1 },
    isPlaceholderData: true,
  });
  read.resolve([beach, photo]);
  await vi.waitFor(() => expect(view.peek(0)).toEqual(beach), { interval: 1 });
  expect(api.viewRows).toHaveBeenLastCalledWith(view.viewId, 2, 0, 256);
  // The older read goes once nothing shows it, as the next version comes.
  sendViewState(api, { ...view.getSnapshot(), version: 3 });
  const reads = library.queries
    .getQueryCache()
    .findAll({ queryKey: ['view', view.viewId, 'page'] });
  expect(reads.map(({ queryKey: { 3: version } }) => version)).toEqual([2]);
  unsubscribe();
  library.dispose();
});

test('a page asked for at a version that has gone is read at the newest', async () => {
  const { api, library } = fixture([photo]);
  const view = await library.openGallery(folderSpec('.'));
  api.viewRows.mockImplementationOnce(() => {
    sendViewState(api, { ...view.getSnapshot(), version: 2 });
    return Promise.resolve(null);
  });
  await expect(view.entry(0)).resolves.toEqual(photo);
  expect(api.viewRows).toHaveBeenLastCalledWith(view.viewId, 2, 0, 256);
  library.dispose();
});

test('a new version leaves where entries were at older ones, which the worker lets go', async () => {
  const { api, library } = fixture([photo]);
  const view = await library.openGallery(folderSpec('.'));
  // As the viewer watches where its photo is, asked at the version it last rendered.
  const observer = new QueryObserver(
    library.queries,
    view.indexQuery(photo.id, view.getSnapshot().version),
  );
  const unsubscribe = observer.subscribe(() => null);
  await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe(0), { interval: 1 });
  // The worker keeps only its latest versions, so it finds nothing at one gone before.
  api.viewIndexOf.mockResolvedValue(-1);
  sendViewState(api, { ...view.getSnapshot(), version: 2 });
  sendViewState(api, { ...view.getSnapshot(), version: 3 });
  await Promise.resolve();
  expect(api.viewIndexOf).toHaveBeenCalledOnce();
  expect(observer.getCurrentResult().data).toBe(0);
  unsubscribe();
  library.dispose();
});

test('where an entry is, asked at a version that has gone, is asked at the newest', async () => {
  const { api, library } = fixture([photo]);
  const view = await library.openGallery(folderSpec('.'));
  api.viewIndexOf.mockImplementationOnce(() => {
    sendViewState(api, { ...view.getSnapshot(), version: 2 });
    return Promise.resolve(null);
  });
  const query = view.indexQuery(photo.id, view.getSnapshot().version);
  await expect(library.queries.fetchQuery(query)).resolves.toBe(0);
  expect(api.viewIndexOf).toHaveBeenLastCalledWith(view.viewId, 2, photo.id);
  library.dispose();
});

test('finds an entry renamed in this window under its new name', async () => {
  const { api, library } = fixture([beach]);
  const view = await library.openGallery(folderSpec('.'));
  const renamed = { ...beach, id: 'shore.jpg', name: 'shore.jpg' };
  api.renameEntry.mockResolvedValueOnce({
    changes: [removed(beach), changed(renamed)],
    entry: renamed,
    kind: 'renamed',
  });
  await library.rename(beach, 'shore.jpg');
  api.viewIndexOf.mockImplementation((_viewId, _version, id) =>
    Promise.resolve(id === 'shore.jpg' ? 0 : -1),
  );
  const query = view.indexQuery(beach.id, view.getSnapshot().version);
  await expect(library.queries.fetchQuery(query)).resolves.toBe(0);
  library.dispose();
});

test('a refresh keeps views open: the worker reads their folders again', async () => {
  const { api, library } = fixture([photo]);
  const view = await library.openGallery(folderSpec('.'));
  await library.refresh();
  expect(api.refresh).toHaveBeenCalledOnce();
  await expect(library.openGallery(folderSpec('.'))).resolves.toBe(view);
  expect(api.closeView).not.toHaveBeenCalled();
  library.dispose();
});

test("caches a folder's state and reads it again on refresh, keeping the old one meanwhile", async () => {
  const { api, library } = fixture();
  const unread = { error: null, missing: false, read: false };
  api.getFolderState.mockResolvedValueOnce(unread);
  await Promise.all([library.folderState('.'), library.folderState('.')]);
  expect(api.getFolderState).toHaveBeenCalledTimes(1);
  expect(api.getFolderState).toHaveBeenCalledWith('.');
  await library.refresh();
  expect(api.refresh).toHaveBeenCalledOnce();
  const { queryKey } = library.folderStateQuery('.');
  expect(library.queries.getQueryData(queryKey)).toEqual(unread);
  await expect(library.folderState('.')).resolves.toMatchObject({ read: true });
  expect(api.getFolderState).toHaveBeenCalledTimes(2);
});

test('a rename settles once what is on screen shows the new name', async () => {
  const renamed = { ...photo, id: 'shore.jpg', name: 'shore.jpg' };
  const { api, library } = fixture([photo]);
  // As a folder preview watches the entry it rates.
  const observer = new QueryObserver(library.queries, library.entryQuery(renamed.id));
  const stop = observer.subscribe(() => null);
  await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true), { interval: 1 });
  expect(observer.getCurrentResult().data).toBeNull();
  api.getEntry.mockResolvedValueOnce(renamed);
  api.renameEntry.mockResolvedValueOnce({
    changes: [removed(photo), changed(renamed)],
    entry: renamed,
    kind: 'renamed',
  });
  await library.rename(photo, 'shore.jpg');
  expect(observer.getCurrentResult().data).toEqual(renamed);
  stop();
});

test('a failed rename changes nothing', async () => {
  const { library } = fixture();
  await expect(library.rename(photo, 'taken.jpg')).resolves.toEqual({
    error: 'Not renamed.',
    kind: 'failed',
  });
  expect(library.edits.currentIdOf(photo.id)).toBe(photo.id);
});

test("a trail comes from the catalog's folders, with no folder's contents read, as on a launch", async () => {
  const bay: PhotoEntry = {
    id: `${child.id}/Bay`,
    kind: 'directory',
    name: 'Bay',
    parentId: child.id,
  };
  const { api, library } = fixture([child, bay]);
  expect(library.trail(bay.id)).toBeNull();
  await library.tree.readOnce();
  expect(library.trail(bay.id)).toEqual([library.root, child, bay]);
  expect(library.trail(`${child.id}/Gone`)).toBeNull();
  expect(api.getFolderState).not.toHaveBeenCalled();
  expect(api.getEntry).not.toHaveBeenCalled();
  library.dispose();
});

test('a view reads its errors again only when their count changes, keeping the last list meanwhile', async () => {
  const { api, library } = fixture([photo]);
  const view = await library.openGallery(folderSpec('.'));
  const first: ReadError[] = [{ entryId: 'a.jpg', message: 'EACCES', path: 'a.jpg' }];
  const second: ReadError[] = [...first, { entryId: 'b.jpg', message: 'EIO', path: 'b.jpg' }];
  api.viewErrors.mockResolvedValueOnce(first);
  sendViewState(api, { ...view.getSnapshot(), errorCount: 1, version: 2 });

  const observer = new QueryObserver(library.queries, view.errorsQuery());
  const unsubscribe = observer.subscribe(() => null);
  await vi.waitFor(() => expect(observer.getCurrentResult().data).toEqual(first), { interval: 1 });
  expect(api.viewErrors).toHaveBeenCalledTimes(1);

  // Unrelated version updates (such as photo details arriving) leave the errors query untouched.
  sendViewState(api, { ...view.getSnapshot(), unread: 0, version: 3 });
  sendViewState(api, { ...view.getSnapshot(), count: 2, version: 4 });
  expect(api.viewErrors).toHaveBeenCalledTimes(1);

  // When more errors are found, the same query refetches while keeping the previous list on screen.
  const nextRead = Promise.withResolvers<ReadError[]>();
  api.viewErrors.mockReturnValueOnce(nextRead.promise);
  sendViewState(api, { ...view.getSnapshot(), errorCount: 2, version: 5 });
  await vi.waitFor(() => expect(api.viewErrors).toHaveBeenCalledTimes(2), { interval: 1 });
  expect(observer.getCurrentResult().data).toEqual(first);
  nextRead.resolve(second);
  await vi.waitFor(() => expect(observer.getCurrentResult().data).toEqual(second), { interval: 1 });

  unsubscribe();
  library.dispose();
});

test('an entry keeps its previous index while a new version moves it and its new place is still pending', async () => {
  const entries: PhotoEntry[] = ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg'].map((name) => ({
    id: name,
    kind: 'image',
    name,
    parentId: '.',
  }));
  const reversed = entries.toReversed();
  const { api, library } = fixture(entries);
  api.viewRows.mockImplementation((_viewId, version, start, count) =>
    Promise.resolve((version < 2 ? entries : reversed).slice(start, start + count)),
  );
  const place = Promise.withResolvers<number>();
  api.viewIndexOf.mockImplementation((_viewId, version, entryId) =>
    version < 2 ? Promise.resolve(entries.findIndex(({ id }) => id === entryId)) : place.promise,
  );
  const view = await library.openGallery(folderSpec('.'));
  const targetId = 'b.jpg';
  const indexOptions = (version: number) => ({
    ...view.indexQuery(targetId, version),
    placeholderData: (previous: number | undefined, query?: { queryKey: readonly unknown[] }) =>
      query?.queryKey[4] === targetId ? previous : undefined,
  });
  const indexObserver = new QueryObserver(library.queries, indexOptions(1));
  const pageObserver = new QueryObserver(library.queries, view.pageQuery(0, 1));
  const stopIndex = indexObserver.subscribe(() => null);
  const stopPage = pageObserver.subscribe(() => null);
  await vi.waitFor(() => expect(indexObserver.getCurrentResult().data).toBe(1), { interval: 1 });
  await vi.waitFor(() => expect(pageObserver.getCurrentResult().data?.rows[0]?.id).toBe('a.jpg'), {
    interval: 1,
  });
  sendViewState(api, { ...view.getSnapshot(), version: 2 });
  indexObserver.setOptions(indexOptions(2));
  pageObserver.setOptions(view.pageQuery(0, 2));
  // The new page lands before `b.jpg`'s new index does: keep its previous index as placeholder.
  await vi.waitFor(() => expect(pageObserver.getCurrentResult().data?.rows[0]?.id).toBe('d.jpg'), {
    interval: 1,
  });
  expect(indexObserver.getCurrentResult()).toMatchObject({ data: 1, isPlaceholderData: true });
  place.resolve(2);
  await vi.waitFor(
    () =>
      expect(indexObserver.getCurrentResult()).toMatchObject({
        data: 2,
        isPlaceholderData: false,
      }),
    { interval: 1 },
  );
  expect(pageObserver.getCurrentResult().data?.rows[2]?.id).toBe(targetId);
  stopIndex();
  stopPage();
  library.dispose();
});
