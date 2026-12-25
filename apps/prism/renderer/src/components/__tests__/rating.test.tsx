import { renderInLibrary } from '#components/__tests__/render';
import { Collection } from '#components/collection/collection';
import { fakeAPI, photo, sendViewState } from '#data/__tests__/fixtures';
import { folderSpec } from '#data/urls';
import { useLibrary } from '#hooks/use-library';
import type { PhotoEntry, Rating, ViewState } from '@prism/shared';
import { Suspense, use, useState } from 'react';
import { expect, test, vi } from 'vitest';
import { userEvent } from 'vitest/browser';

/** Three photos, each a copy, so a test can change their rows as the catalog would. */
function threePhotos(): PhotoEntry[] {
  return ['IMG_00000.jpg', 'IMG_00001.jpg', 'IMG_00002.jpg'].map((name) => ({
    id: name,
    kind: 'image',
    name,
    parentId: '.',
  }));
}

/** The root's photos in a grid, with the selection kept as the grid view keeps it. */
function RootGrid() {
  const library = useLibrary();
  const view = use(library.view(folderSpec('.')));
  const [selectedId, setSelectedId] = useState<string | null>(null);
  return (
    <Collection
      view={view}
      selectedId={selectedId}
      onSelect={(entry) => setSelectedId(entry.id)}
      size={170}
    />
  );
}

function renderGrid(api: ReturnType<typeof fakeAPI>) {
  return renderInLibrary(
    <Suspense>
      <RootGrid />
    </Suspense>,
    { api },
  );
}

/** Settles once the window has drawn what changed so far. */
function nextFrame() {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  });
}

/** Writes a rating into `rows`, as the catalog does before the worker answers with it. */
function store(rows: PhotoEntry[], entryId: string, rating: Rating | null) {
  const entry = rows.find(({ id }) => id === entryId) ?? photo;
  delete entry.rating;
  if (rating !== null) {
    entry.rating = rating;
  }
  return { entry: { ...entry }, kind: 'rated' as const };
}

/** A fake library of three photos, which rates each once `answer` lets it through. */
function rated(answer: () => Promise<unknown>) {
  const rows = threePhotos();
  const api = fakeAPI(rows);
  api.rateEntry.mockImplementation(async (entryId, rating) => {
    await answer();
    return store(rows, entryId, rating);
  });
  return api;
}

test('a digit rates the selection, shown on its card at once, and the same digit unrates it', async () => {
  const written = Promise.withResolvers<null>();
  const api = rated(() => written.promise);
  const { screen } = await renderGrid(api);
  const card = screen.getByRole('option', { name: 'IMG_00001.jpg' });
  await card.click();
  await userEvent.keyboard('3');
  // The stars show while the rating is still being written.
  await expect.element(card.getByLabelText('3 stars')).toBeVisible();
  expect(api.rateEntry).toHaveBeenLastCalledWith('IMG_00001.jpg', 3);
  written.resolve(null);
  await expect.poll(() => api.rateEntry.mock.calls.length).toBe(1);
  await expect.element(card.getByLabelText('3 stars')).toBeVisible();

  await userEvent.keyboard('3');
  await expect.poll(() => api.rateEntry.mock.lastCall).toEqual(['IMG_00001.jpg', null]);
  await expect.element(card.getByLabelText('3 stars')).not.toBeInTheDocument();
});

test('the stars of a photo rated for the first time stay while a new version of the view is read', async () => {
  const api = rated(() => Promise.resolve());
  // Reads give copies, as the worker's do, so rows read before the rating stay unrated. Once
  // `reads` is set, each waits to be let through.
  const readRows = api.viewRows.getMockImplementation();
  let reads: PromiseWithResolvers<null>[] | null = null;
  api.viewRows.mockImplementation(async (...args) => {
    const read = Promise.withResolvers<null>();
    if (reads) {
      reads.push(read);
      await read.promise;
    }
    return structuredClone((await readRows?.(...args)) ?? null);
  });
  const { library, screen } = await renderGrid(api);
  const card = screen.getByRole('option', { name: 'IMG_00001.jpg' });
  await card.click();
  const held: PromiseWithResolvers<null>[] = [];
  reads = held;
  await userEvent.keyboard('3');
  // The rating reads the rows on screen again, and then the view's next version comes.
  await vi.waitFor(() => expect(held).toHaveLength(1));
  const opened = (await api.openView.mock.results[0]?.value) as ViewState;
  sendViewState(api, { ...opened, version: 2 });
  await vi.waitFor(() => expect(held).toHaveLength(2));
  const stars = card.getByLabelText('3 stars').element();
  held[0]?.resolve(null);
  // The rating is no longer pending, so the stars are the row's own, as last read.
  await vi.waitFor(() => expect(library.edits.getSnapshot().edits.size).toBe(0));
  await nextFrame();
  held[1]?.resolve(null);
  await nextFrame();
  // Stars that went out for a moment would be new ones by now.
  expect(stars.isConnected).toBe(true);
});
