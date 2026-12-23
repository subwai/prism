import { fakeHosts } from '#components/__tests__/fake-hosts';
import { renderInLibrary } from '#components/__tests__/render';
import { ChooseLibraryFolderDialog } from '#components/hosts/choose-library-folder-dialog';
import { describe, expect, test, vi } from 'vitest';

describe('ChooseLibraryFolderDialog', () => {
  test('browses drives, enters subfolders, navigates up, disables unreadable folders, and saves library root', async () => {
    const hosts = fakeHosts({
      folders: {
        'host-1:': {
          currentPath: null,
          entries: [
            {
              hasSubfolders: true,
              name: '/Volumes/Photos',
              path: '/Volumes/Photos',
              readable: true,
            },
            { hasSubfolders: false, name: '/System', path: '/System', readable: false },
          ],
          parentPath: null,
        },
        'host-1:/Volumes/Photos': {
          currentPath: '/Volumes/Photos',
          entries: [
            {
              hasSubfolders: false,
              name: '2026',
              path: '/Volumes/Photos/2026',
              readable: true,
            },
          ],
          parentPath: null,
        },
      },
    });
    const onSelected = vi.fn();
    const { screen } = await renderInLibrary(
      <ChooseLibraryFolderDialog
        host={{ displayName: 'Studio Mac', hostId: 'host-1' }}
        onSelected={onSelected}
        onClose={() => null}
      />,
      { hosts },
    );

    await expect.element(screen.getByText('/Volumes/Photos')).toBeVisible();
    await expect.element(screen.getByText('No access')).toBeVisible();
    await expect.element(screen.getByRole('button', { name: /\/System/u })).toBeDisabled();

    // Open /Volumes/Photos and verify Up returns to Drives.
    await screen.getByRole('button', { name: 'Open' }).click();
    await expect.element(screen.getByRole('button', { name: '2026' })).toBeVisible();

    await screen.getByRole('button', { name: 'Up' }).click();
    await expect.element(screen.getByText('/System')).toBeVisible();

    // Select /Volumes/Photos and confirm as library root.
    await screen.getByRole('button', { name: '/Volumes/Photos' }).click();
    await screen.getByRole('button', { name: 'Use this folder' }).click();

    expect(hosts.setLibraryRoot).toHaveBeenCalledWith({
      hostId: 'host-1',
      path: '/Volumes/Photos',
    });
    expect(onSelected).toHaveBeenCalledWith({
      hostId: 'host-1',
      libraryId: 'lib-host-1',
      libraryName: 'Photos',
    });
  });

  test('shows permission error and allows retrying folder browse', async () => {
    const hosts = fakeHosts();
    hosts.browseFolders
      .mockRejectedValueOnce(new Error('Permission denied reading disk roots.'))
      .mockResolvedValueOnce({
        currentPath: null,
        entries: [{ hasSubfolders: false, name: '/Photos', path: '/Photos', readable: true }],
        parentPath: null,
      });

    const { screen } = await renderInLibrary(
      <ChooseLibraryFolderDialog
        host={{ displayName: 'Linux Box', hostId: 'host-2' }}
        onSelected={() => null}
        onClose={() => null}
      />,
      { hosts },
    );

    await expect.element(screen.getByText('Could not read folders on this host')).toBeVisible();
    await expect.element(screen.getByText('Permission denied reading disk roots.')).toBeVisible();

    await screen.getByRole('button', { name: 'Try again' }).click();
    await expect.element(screen.getByRole('button', { name: '/Photos' })).toBeVisible();
  });
});
