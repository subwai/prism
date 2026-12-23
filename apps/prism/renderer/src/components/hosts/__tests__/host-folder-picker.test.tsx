import { fakeHosts } from '#components/__tests__/fake-hosts';
import { renderInLibrary } from '#components/__tests__/render';
import { ChooseLibraryFolderDialog } from '#components/hosts/choose-library-folder-dialog';
import { expect, test, vi } from 'vitest';

// How the picker itself works is tested with it, in the design system.

test('sets the picked folder as the host’s library, and says why when the host can’t', async () => {
  const hosts = fakeHosts({
    folders: {
      'host-1:': {
        currentPath: null,
        entries: [
          { hasSubfolders: true, isDrive: true, name: 'Photos', path: '/photos', readable: true },
        ],
        parentPath: null,
      },
    },
  });
  hosts.setLibraryRoot.mockRejectedValueOnce(
    new Error(
      "Error invoking remote method 'hosts:set-library-root': SyncTransportError: The host can’t read it.",
    ),
  );
  const onSelected = vi.fn();
  const { screen } = await renderInLibrary(
    <ChooseLibraryFolderDialog
      host={{ displayName: 'Studio Mac', hostId: 'host-1' }}
      onSelected={onSelected}
      onClose={() => null}
    />,
    { hosts },
  );

  await screen.getByRole('option', { name: 'Photos' }).click();
  const useButton = screen.getByRole('button', { name: 'Use This Folder' });
  await useButton.click();
  await expect.element(screen.getByRole('alert')).toHaveTextContent('The host can’t read it.');
  expect(onSelected).not.toHaveBeenCalled();

  await useButton.click();
  await expect
    .poll(() => onSelected)
    .toHaveBeenCalledExactlyOnceWith({
      hostId: 'host-1',
      libraryId: 'lib-host-1',
      libraryName: 'photos',
    });
  expect(hosts.setLibraryRoot).toHaveBeenLastCalledWith({ hostId: 'host-1', path: '/photos' });
});
