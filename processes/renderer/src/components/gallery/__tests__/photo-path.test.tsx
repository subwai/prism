import { fakeFolder, PHOTOS } from '#components/__tests__/fake-folder';
import { renderApp } from '#components/__tests__/render';
import { expect, test } from 'vitest';

test('the status bar shows the selected photo’s path from the open folder, and each folder on it opens', async () => {
  const api = fakeFolder([
    {
      children: [{ children: [{ children: PHOTOS, name: 'vacation' }], name: '10' }],
      name: '2024',
    },
  ]);
  const { screen } = await renderApp({ api });
  await screen.getByRole('option', { name: '2024' }).dblClick();
  // Taking in subfolders, the filmstrip shows photos from deep inside the open folder.
  await screen.getByRole('button', { name: 'Include subfolders' }).click();
  await screen.getByRole('button', { name: 'Filmstrip view' }).click();
  await screen
    .getByRole('listbox', { name: 'Photo filmstrip' })
    .getByRole('option', { name: 'portrait.jpg' })
    .click();
  const path = screen.getByRole('navigation', { name: 'Path from the open folder' });
  await expect.element(path).toHaveTextContent('10vacationportrait.jpg');
  await expect
    .element(path.getByRole('button', { name: 'portrait.jpg' }))
    .toHaveAttribute('aria-current', 'location');

  await path.getByRole('button', { name: 'vacation' }).click();
  const folderPath = screen.getByRole('navigation', { name: 'Folder path' });
  await expect
    .element(folderPath.getByRole('button', { name: 'vacation' }))
    .toHaveAttribute('aria-current', 'location');
});
