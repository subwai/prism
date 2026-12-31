import { renderInLibrary } from '#components/__tests__/render';
import { viewer } from '#components/viewer/__tests__/open-photo';
import { ImageViewer } from '#components/viewer/image-viewer';
import { fakeAPI } from '#data/__tests__/fixtures';
import type { PhotoEntry } from '@prism/shared';
import small from '@prism/test-media/small.jpg?url';
import { useState } from 'react';
import { expect, test } from 'vitest';
import { userEvent } from 'vitest/browser';

function photo(name: string): PhotoEntry {
  return { id: name, kind: 'image', name, parentId: '.' };
}

const PHOTOS = ['1.jpg', '2.jpg', '3.jpg', '4.jpg'].map((name) => photo(name));

function BrowsableViewer({ entries, initial }: { entries: PhotoEntry[]; initial: number }) {
  const [index, setIndex] = useState(initial);
  return (
    <ImageViewer
      autoFocus
      browsing={{
        count: entries.length,
        index,
        neighbor: (offset) => entries[index + offset],
        step: (offset) => setIndex(index + offset),
      }}
      selected={entries[index] ?? null}
    />
  );
}

/**
 * Shows `entries` in the viewer, from the one at `initial`. No original has a URL, and so none loads,
 * until `answer` gives it one.
 */
async function openViewer(entries: PhotoEntry[], initial: number) {
  const api = fakeAPI(entries);
  const urls = new Map(entries.map(({ id }) => [id, Promise.withResolvers<string>()]));
  api.getOriginalURL.mockImplementation(
    (id) => urls.get(id)?.promise ?? Promise.reject(new Error(`There is no ${id}.`)),
  );
  const { library, screen } = await renderInLibrary(
    <BrowsableViewer entries={entries} initial={initial} />,
    { api },
  );
  (viewer(screen).element() as HTMLElement).focus();
  return {
    answer: (name: string) => urls.get(name)?.resolve(`${small}?${name}`),
    isLoading: (name: string) => library.queries.isFetching({ queryKey: ['original', name] }) > 0,
    refuse: (name: string) => urls.get(name)?.reject(new Error('The original is missing.')),
    /** The photos whose originals were asked for, in order. */
    requested: () => api.getOriginalURL.mock.calls.map(([id]) => id),
    screen,
    shown: (name: string) => viewer(screen).getByRole('img', { name }),
  };
}

test('loads the next photo, and only that one, once the photo on screen has loaded', async () => {
  const { answer, requested, screen, shown } = await openViewer(PHOTOS, 0);
  await expect.poll(requested).toEqual(['1.jpg']);
  answer('1.jpg');
  await expect.element(shown('1.jpg')).toBeVisible();
  await expect.poll(requested).toEqual(['1.jpg', '2.jpg']);
  answer('2.jpg');
  await expect.poll(() => screen.container.querySelector(`img[src="${small}?2.jpg"]`)).toBeTruthy();
  await expect.element(shown('1.jpg')).toBeVisible();
  expect(requested()).toEqual(['1.jpg', '2.jpg']);

  // Stepping to it asks for nothing but the one after it.
  await userEvent.keyboard('{ArrowRight}');
  await expect.element(shown('2.jpg')).toBeVisible();
  await expect.poll(requested).toEqual(['1.jpg', '2.jpg', '3.jpg']);
});

test('stepping to a photo that is still loading carries on with it, and turning back cancels it', async () => {
  const { answer, isLoading, requested, shown } = await openViewer(PHOTOS, 1);
  answer('2.jpg');
  await expect.poll(() => isLoading('3.jpg')).toBe(true);
  await userEvent.keyboard('{ArrowRight}');
  answer('3.jpg');
  await expect.element(shown('3.jpg')).toBeVisible();
  await expect.poll(() => isLoading('4.jpg')).toBe(true);
  expect(requested()).toEqual(['2.jpg', '3.jpg', '4.jpg']);

  await userEvent.keyboard('{ArrowLeft}');
  await expect.element(shown('2.jpg')).toBeVisible();
  expect(isLoading('4.jpg')).toBe(false);
  // The next one is now the one before.
  await expect.poll(requested).toEqual(['2.jpg', '3.jpg', '4.jpg', '1.jpg']);
});

test('a next photo that is missing goes unmentioned, and a video is not loaded', async () => {
  const video: PhotoEntry = { ...photo('3.mp4'), kind: 'video' };
  const { answer, isLoading, refuse, requested, screen, shown } = await openViewer(
    [...PHOTOS.slice(0, 2), video],
    0,
  );
  answer('1.jpg');
  await expect.poll(requested).toEqual(['1.jpg', '2.jpg']);
  refuse('2.jpg');
  await expect.poll(() => isLoading('2.jpg')).toBe(false);
  await expect.element(shown('1.jpg')).toBeVisible();
  expect(screen.getByText('Unable to display this photo').query()).toBeNull();

  await userEvent.keyboard('{ArrowRight}');
  await expect.element(screen.getByText('Unable to display this photo')).toBeVisible();
  expect(requested()).toEqual(['1.jpg', '2.jpg']);
});
