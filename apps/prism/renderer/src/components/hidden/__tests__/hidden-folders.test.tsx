import { saveKeybindings } from '#components/__tests__/fake-app';
import { fakeFolder, PHOTOS } from '#components/__tests__/fake-folder';
import { fakeHidden } from '#components/__tests__/fake-hidden';
import { renderApp } from '#components/__tests__/render';
import { describe, expect, test } from 'vitest';

describe('hidden folders UI', () => {
  test('unlocks with preset code, shows unlocked banner and hidden badge, and locks again', async () => {
    const api = fakeFolder([...PHOTOS, { children: [], name: 'Trips' }]);
    const hidden = fakeHidden({
      hasCode: true,
      hasHiddenFolders: true,
      hiddenFolders: ['Trips'],
      method: 'code',
      unlocked: false,
    });
    const { screen } = await renderApp({ api, hidden });

    // Lock button appears in sidebar because the library has hidden folders.
    const unlockButton = screen.getByRole('button', { name: 'Unlock hidden folders' });
    await expect.element(unlockButton).toBeVisible();
    await unlockButton.click();

    // Unlock dialog opens for preset code; wrong code displays inline error.
    const codeInput = screen.getByLabelText('Preset code');
    await expect.element(codeInput).toBeVisible();
    await codeInput.fill('0000');
    await screen.getByRole('button', { name: 'Unlock' }).click();
    await expect.element(screen.getByRole('alert')).toHaveTextContent('Incorrect code.');

    // Correct code unlocks and shows the unlocked banner and hidden badge on Trips.
    await codeInput.fill('1234');
    await screen.getByRole('button', { name: 'Unlock' }).click();
    await expect.element(screen.getByText('Hidden folders are visible')).toBeVisible();
    await expect.element(screen.getByLabelText('Hidden folder').first()).toBeVisible();

    // Clicking Lock in the banner locks immediately and hides the banner.
    await screen.getByRole('button', { exact: true, name: 'Lock' }).click();
    await expect.element(screen.getByText('Hidden folders are visible')).not.toBeInTheDocument();
  });

  test('opens Hidden Folders Settings from menu event and switches to preset code', async () => {
    const api = fakeFolder(PHOTOS);
    const hidden = fakeHidden({
      hasCode: false,
      hasHiddenFolders: false,
      method: 'system',
      systemAuthAvailable: true,
      unlocked: false,
    });
    const { screen } = await renderApp({ api, hidden });

    await expect.element(screen.getByRole('tree', { name: 'Folders' })).toBeVisible();
    hidden.emitOpenSettings();
    await expect.element(screen.getByText('Hidden Folders Settings')).toBeVisible();

    await screen.getByRole('button', { name: 'Preset code' }).click();
    await screen.getByLabelText('Preset code').fill('5678');
    await screen.getByLabelText('Confirm preset code').fill('5678');
    await screen.getByRole('button', { name: 'Save' }).click();

    await expect.element(screen.getByText('Hidden Folders Settings')).not.toBeInTheDocument();
    expect((await hidden.getStatus()).method).toBe('code');
    expect((await hidden.getStatus()).hasCode).toBe(true);
  });

  test('navigates out of a hidden folder when main auto-locks', async () => {
    const api = fakeFolder([
      ...PHOTOS,
      {
        children: [{ color: '#336699', height: 300, name: 'secret.jpg', width: 400 }],
        name: 'Trips',
      },
    ]);
    const hidden = fakeHidden({
      hasHiddenFolders: true,
      hiddenFolders: ['Trips'],
      unlocked: true,
    });
    const { screen } = await renderApp({ api, hidden, initialEntry: '/library/grid?folder=Trips' });

    await expect.element(screen.getByText('Hidden folders are visible')).toBeVisible();
    await expect.element(screen.getByRole('option', { name: 'secret.jpg' })).toBeVisible();

    // Simulate OS sleep / screen lock auto-lock from the main process.
    hidden.emitStatus({ unlocked: false });

    await expect.element(screen.getByText('Hidden folders are visible')).not.toBeInTheDocument();
    await expect.element(screen.getByRole('option', { name: 'landscape.jpg' })).toBeVisible();
    await expect
      .element(screen.getByRole('option', { name: 'secret.jpg' }))
      .not.toBeInTheDocument();
  });

  test('shows the unlock shortcut label in the toast after hiding a folder', async () => {
    const api = fakeFolder([...PHOTOS, { children: [], name: 'Trips' }]);
    api.showEntryMenu.mockResolvedValue('hide');
    const { screen } = await renderApp({ api });

    const trips = screen.getByRole('option', { name: 'Trips' });
    await expect.element(trips).toBeVisible();
    await trips.click({ button: 'right' });

    await expect.element(screen.getByText('Hidden “Trips” · Unlock with ⇧⌘H')).toBeVisible();
  });

  test('falls back to the View menu hint when the unlock shortcut is unbound', async () => {
    const api = fakeFolder([...PHOTOS, { children: [], name: 'Trips' }]);
    api.showEntryMenu.mockResolvedValue('hide');
    const { screen } = await renderApp({ api });
    saveKeybindings([{ command: '-toggleHiddenFolders', key: 'cmd+shift+h' }]);

    const trips = screen.getByRole('option', { name: 'Trips' });
    await expect.element(trips).toBeVisible();
    await trips.click({ button: 'right' });

    await expect
      .element(screen.getByText('Hidden “Trips” · Unlock from the View menu'))
      .toBeVisible();
  });
});
