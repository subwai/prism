import { violations } from '#components/__tests__/axe';
import { renderApp } from '#components/__tests__/render';
import { expect, test } from 'vitest';

test('a view that fails to open offers a way back to the library', async () => {
  const { api, screen } = await renderApp();
  await expect.element(screen.getByRole('option', { name: 'clip.webm' })).toBeVisible();
  const opened = api.openView.getMockImplementation();
  // As the main process answers a view it turns down.
  api.openView.mockRejectedValue(new Error('Invalid view.'));
  await screen.getByRole('combobox', { name: 'Search current view' }).fill('clip');
  await expect
    .element(screen.getByRole('heading', { name: 'Unable to read this folder' }))
    .toBeVisible();
  await expect.element(screen.getByText('Invalid view.')).toBeVisible();
  await expect.element(screen.getByRole('button', { name: 'Go Back' })).toBeVisible();
  await expect(violations(screen.container)).resolves.toEqual([]);
  if (opened) {
    api.openView.mockImplementation(opened);
  }
  await screen.getByRole('link', { name: 'Show Library' }).click();
  await expect.element(screen.getByRole('option', { name: 'clip.webm' })).toBeVisible();
});
