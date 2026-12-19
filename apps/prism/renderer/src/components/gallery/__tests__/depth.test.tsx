import { fakeFolder, PHOTOS } from '#components/__tests__/fake-folder';
import { renderApp } from '#components/__tests__/render';
import { sendActivity } from '#data/__tests__/fixtures';
import { IDLE_ACTIVITY } from '@prism/shared';
import { describe, expect, test } from 'vitest';

/** The end-to-end tests' photos, with one more in a folder inside a folder. */
const NESTED = fakeFolder([
  ...PHOTOS,
  {
    children: [
      { children: [{ color: '#aa3355', height: 300, name: 'deep.jpg', width: 400 }], name: '2024' },
    ],
    name: 'Trips',
  },
]);

/** The names of the cards the grid or filmstrip shows. */
function shownNames(list: Element) {
  return [...list.querySelectorAll('[role="option"]')].map((option) =>
    option.getAttribute('aria-label'),
  );
}

describe('including subfolders', () => {
  test('a deep grid shows every photo and video inside the folder, and no folders', async () => {
    const { screen } = await renderApp({ api: NESTED });
    const grid = screen.getByRole('listbox', { name: 'Folder contents' });
    // Direct, as every view starts: the folder's own entries, its folder among them.
    await expect.element(grid.getByRole('option', { name: 'Trips' })).toBeVisible();
    expect(shownNames(grid.element())).not.toContain('deep.jpg');

    await screen.getByRole('button', { name: 'Include subfolders' }).click();
    await expect.element(grid.getByRole('option', { name: 'deep.jpg' })).toBeVisible();
    expect(grid.element().querySelectorAll('[aria-description="Folder"]')).toHaveLength(0);
    expect(shownNames(grid.element())).not.toContain('Trips');
  });

  test('stays on when the view switches, and goes back to the folder itself', async () => {
    const { screen } = await renderApp({ api: NESTED });
    await screen.getByRole('button', { name: 'Include subfolders' }).click();
    await screen.getByRole('button', { name: 'Filmstrip view' }).click();
    const strip = screen.getByRole('listbox', { name: 'Photo filmstrip' });
    await expect.element(strip.getByRole('option', { name: 'deep.jpg' })).toBeInTheDocument();
    await expect
      .element(screen.getByRole('button', { name: 'Include subfolders' }))
      .toHaveAttribute('aria-pressed', 'true');

    await screen.getByRole('button', { name: 'This folder only' }).click();
    await expect.poll(() => shownNames(strip.element())).not.toContain('deep.jpg');
    expect(shownNames(strip.element())).toContain('small.jpg');
  });
});

test('a folder holding only folders offers its subfolders in the filmstrip, offline too', async () => {
  const { api, screen } = await renderApp({
    api: fakeFolder([{ children: PHOTOS, name: 'Trips' }]),
  });
  // Offline, the folder's read waits for the share, but the catalog has it whole.
  sendActivity(api, { ...IDLE_ACTIVITY, offline: true });
  await screen.getByRole('button', { name: 'Filmstrip view' }).click();
  await expect
    .element(screen.getByRole('heading', { name: 'No photos in this folder itself' }))
    .toBeVisible();
  expect(screen.getByText('Looking around…').query()).toBeNull();

  await screen.getByRole('button', { exact: true, name: 'Include Subfolders' }).click();
  const strip = screen.getByRole('listbox', { name: 'Photo filmstrip' });
  await expect.element(strip.getByRole('option', { name: 'small.jpg' })).toBeInTheDocument();
});
