import { fakeFolder, PHOTOS } from '#components/__tests__/fake-folder';
import { renderApp } from '#components/__tests__/render';
import { runCommand } from '#keyboard/commands';
import { describe, expect, test } from 'vitest';

const NESTED = [
  ...PHOTOS,
  {
    children: [{ color: '#aa3355', height: 300, name: 'deep.jpg', width: 400 }],
    name: 'Trips',
  },
];

describe('view mode and depth commands', () => {
  test('toggleView steps through grid, filmstrip, reader, and back to grid', async () => {
    const { screen } = await renderApp();
    await expect.element(screen.getByRole('listbox', { name: 'Folder contents' })).toBeVisible();

    runCommand('toggleView');
    await expect.element(screen.getByRole('listbox', { name: 'Photo filmstrip' })).toBeVisible();

    runCommand('toggleView');
    await expect.element(screen.getByRole('region', { name: 'Pages' })).toBeVisible();

    runCommand('toggleView');
    await expect.element(screen.getByRole('listbox', { name: 'Folder contents' })).toBeVisible();
  });

  test('toggleDepth includes subfolders and leaves them out again', async () => {
    const { screen } = await renderApp({ api: fakeFolder(NESTED) });
    const deep = screen.getByRole('button', { name: 'Include subfolders' });
    await expect.element(deep).toHaveAttribute('aria-pressed', 'false');

    runCommand('toggleDepth');
    await expect.element(deep).toHaveAttribute('aria-pressed', 'true');
    await expect.element(screen.getByRole('option', { name: 'deep.jpg' })).toBeVisible();

    runCommand('toggleDepth');
    await expect.element(deep).toHaveAttribute('aria-pressed', 'false');
    await expect.element(screen.getByRole('option', { name: 'deep.jpg' })).not.toBeInTheDocument();
  });
});
