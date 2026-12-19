import { fakeFolder } from '#components/__tests__/fake-folder';
import { renderApp } from '#components/__tests__/render';
import { changed, sendUpdate } from '#data/__tests__/fixtures';
import type { Rating } from '@prism/shared';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { userEvent } from 'vitest/browser';

// A folder opens once its thumbnails are cached, so each shows whole from its first frame.
vi.mock(import('@prism/shared'), async (importOriginal) => {
  const shared = await importOriginal();
  const { servedThumbnailURL } = await import('#components/__tests__/served-thumbnails');
  return { ...shared, cachedThumbnailURL: servedThumbnailURL(shared.cachedThumbnailURL) };
});

const photo = (name: string, color: string) => ({ color, height: 300, name, width: 400 });

/** A folder with a subfolder inside a subfolder, opened in the grid with the first selected. */
async function openNestedFolder(api = nestedFolder()) {
  const app = await renderApp({ api });
  await app.screen
    .getByRole('listbox', { name: 'Folder contents' })
    .getByRole('option', { name: 'Trips' })
    .click();
  return app;
}

function nestedFolder() {
  return fakeFolder([
    {
      children: [
        photo('a.jpg', '#2a5d9f'),
        photo('b.jpg', '#8a6d2f'),
        { children: [photo('c.jpg', '#3f8a4f'), photo('d.jpg', '#9f2a5d')], name: 'Beach' },
      ],
      name: 'Trips',
    },
  ]);
}

describe('folder cover preview', () => {
  test('Shift-Space shows the cover of the selected folder, and closes it again', async () => {
    const { screen } = await openNestedFolder();
    await userEvent.keyboard('{Shift>}[Space]{/Shift}');
    const sheet = screen.getByRole('dialog', { name: /^[ab]\.jpg$/u });
    await expect.element(sheet.getByText(/^Cover of Trips/u)).toBeVisible();
    await expect.element(sheet.getByRole('img')).toBeVisible();
    await userEvent.keyboard('{Shift>}[Space]{/Shift}');
    await expect.element(sheet).not.toBeInTheDocument();
  });

  test("shows the whole photo, read by its ID, as a folder's tile keeps only what finds a cover's thumbnail", async () => {
    const api = nestedFolder();
    const listed = api.getEntry.getMockImplementation();
    api.getEntry.mockImplementation(async (id) => {
      const entry = await listed?.(id);
      return entry ? { ...entry, exif: { camera: 'Test Camera' } } : null;
    });
    const { screen } = await openNestedFolder(api);
    await userEvent.keyboard('{Shift>}[Space]{/Shift}');
    const sheet = screen.getByRole('dialog', { name: /^[ab]\.jpg$/u });
    await expect.element(sheet.getByText(/^Cover of Trips.*Test Camera/u)).toBeVisible();
  });
});

describe('folder preview', () => {
  test('moving between folders shows each one whole, never a loading state', async () => {
    const { screen } = await openNestedFolder();
    await userEvent.keyboard('[Space]');
    const sheet = screen.getByRole('dialog', { name: 'Trips' });
    await expect.element(sheet.getByRole('option', { name: 'a.jpg' })).toBeVisible();
    await expect
      .poll(() => sheet.getByRole('option', { name: 'a.jpg' }).element().querySelector('img'))
      .toBeTruthy();
    // Counts every commit that showed the folder loading, or a photo's tile without its image.
    const dialog = sheet.element();
    let gaps = 0;
    const observer = new MutationObserver(() => {
      const loading = dialog.textContent?.includes('Reading folder…');
      const empty = [...dialog.querySelectorAll('[role="option"]')].some(
        (option) =>
          option.getAttribute('aria-label')?.endsWith('.jpg') &&
          !option.querySelector<HTMLImageElement>('img')?.complete,
      );
      if (loading || empty) {
        gaps += 1;
      }
    });
    observer.observe(dialog, { attributes: true, childList: true, subtree: true });
    await sheet.getByRole('option', { name: 'Beach' }).click();
    await userEvent.keyboard('{Enter}');
    await expect
      .element(screen.getByRole('dialog', { name: 'Beach' }).getByRole('option', { name: 'c.jpg' }))
      .toBeVisible();
    await screen.getByRole('button', { name: 'Up in folder preview' }).click();
    await expect.element(sheet.getByRole('option', { name: 'a.jpg' })).toBeVisible();
    observer.disconnect();
    expect(gaps).toBe(0);
  });

  test('browsing photos opened from it leaves the folder still, under the photo', async () => {
    const { screen } = await openNestedFolder();
    await userEvent.keyboard('[Space]');
    const sheet = screen.getByRole('dialog', { name: 'Trips' });
    await sheet.getByRole('option', { name: 'a.jpg' }).click();
    await userEvent.keyboard('{Enter}');
    await expect
      .element(screen.getByRole('dialog', { name: 'a.jpg' }).getByRole('img'))
      .toBeVisible();
    // A view transition draws its snapshots over every dialog, so one here would show the
    // folder's grid over the photo.
    let transitions = 0;
    const start = document.startViewTransition.bind(document);
    document.startViewTransition = ((update) => {
      transitions += 1;
      return start(update);
    }) as typeof document.startViewTransition;
    onTestFinished(() => {
      document.startViewTransition = start;
    });
    await userEvent.keyboard('{ArrowRight}');
    await expect
      .element(screen.getByRole('dialog', { name: 'b.jpg' }).getByRole('img'))
      .toBeVisible();
    await userEvent.keyboard('{ArrowLeft}');
    await expect
      .element(screen.getByRole('dialog', { name: 'a.jpg' }).getByRole('img'))
      .toBeVisible();
    expect(transitions).toBe(0);
  });
});

/** The library, its folder Trips rated `rating` in the catalog, which answers for it alone. */
async function ratedTrips(rating: Rating) {
  const api = nestedFolder();
  const trips = await api.getEntry('Trips');
  api.getEntry.mockImplementation((id) =>
    Promise.resolve(id === 'Trips' && trips ? { ...trips, rating } : null),
  );
  api.getEntry.mockClear();
  const app = await openNestedFolder(api);
  await userEvent.keyboard('[Space]');
  const stars = app.screen.getByRole('dialog', { name: 'Trips' }).getByRole('group', {
    name: 'Folder rating',
  });
  return { ...app, api, stars, trips };
}

describe('folder preview rating', () => {
  test("shows the folder's rating, read by its ID alone, and a chosen one at once until it fails", async () => {
    const { api, stars } = await ratedTrips(2);
    await expect
      .element(stars.getByRole('button', { name: '2 stars' }))
      .toHaveAttribute('aria-pressed', 'true');
    expect(api.getEntry.mock.calls.map(([id]) => id)).toEqual(['Trips']);
    const failed = Promise.withResolvers<null>();
    api.rateEntry.mockImplementationOnce(async () => {
      await failed.promise;
      return { error: 'It is on a disk that can’t be changed.', kind: 'failed' };
    });
    await stars.getByRole('button', { name: '4 stars' }).click();
    await expect
      .element(stars.getByRole('button', { name: '4 stars' }))
      .toHaveAttribute('aria-pressed', 'true');
    expect(api.rateEntry).toHaveBeenLastCalledWith('Trips', 4);
    failed.resolve(null);
    await expect
      .element(stars.getByRole('button', { name: '2 stars' }))
      .toHaveAttribute('aria-pressed', 'true');
  });

  test('a rating that took, or a change on disk, reads the folder again', async () => {
    const { api, stars, trips } = await ratedTrips(2);
    if (!trips) {
      throw new Error('Trips is listed');
    }
    await expect
      .element(stars.getByRole('button', { name: '2 stars' }))
      .toHaveAttribute('aria-pressed', 'true');
    api.rateEntry.mockResolvedValueOnce({ entry: { ...trips, rating: 3 }, kind: 'rated' });
    api.getEntry.mockResolvedValueOnce({ ...trips, rating: 3 });
    await stars.getByRole('button', { name: '3 stars' }).click();
    await expect.poll(() => api.getEntry.mock.calls.length).toBe(2);
    await expect
      .element(stars.getByRole('button', { name: '3 stars' }))
      .toHaveAttribute('aria-pressed', 'true');
    // As another app on the same library rates it, and the watcher reports the folder changed.
    api.getEntry.mockResolvedValueOnce({ ...trips, rating: 5 });
    sendUpdate(api, { changes: { changed: [changed(trips)], everything: false }, views: [] });
    await expect
      .element(stars.getByRole('button', { name: '5 stars' }))
      .toHaveAttribute('aria-pressed', 'true');
  });
});
