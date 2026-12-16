import { fakePinnedOriginals } from '#components/__tests__/fake-pinned-originals';
import { renderInLibrary } from '#components/__tests__/render';
import { PinFolderButton } from '#components/pinned-originals/pin-folder-button';
import { fakeAPI, photo, sendActivity } from '#data/__tests__/fixtures';
import { IDLE_ACTIVITY, type PhotoRoot } from '@prism/shared';
import { describe, expect, test, vi } from 'vitest';

const HOST_ROOT: Partial<PhotoRoot> = {
  location: 'network',
  name: 'Family Archive',
  source: { hostId: 'host-1', kind: 'host', libraryId: 'lib-1' },
};

/** Reports `folders` as pinned, as the worker's activity does. */
function reportPinned(api: ReturnType<typeof fakeAPI>, folders: string[]) {
  sendActivity(api, {
    ...IDLE_ACTIVITY,
    pinned: { counts: null, folders, phase: 'idle', wait: null },
  });
}

describe('the pin button of a library on a host', () => {
  test('pins the folder shown, stays pressed, and unpins it again', async () => {
    const api = fakeAPI([photo]);
    const pinnedOriginals = fakePinnedOriginals();
    const { screen } = await renderInLibrary(<PinFolderButton folderId="Trips" />, {
      api,
      pinnedOriginals,
      root: HOST_ROOT,
    });
    reportPinned(api, []);
    const button = screen.getByRole('button', { name: 'Keep Originals on This Mac' });
    await expect.element(button).toHaveAttribute('aria-pressed', 'false');

    await button.click();
    expect(pinnedOriginals.setFolderPinned).toHaveBeenCalledWith('Trips', true);
    // Pressed from the answer on, without waiting for the worker's next report.
    await expect.element(button).toHaveAttribute('aria-pressed', 'true');
    await vi.waitFor(() => expect(button.element()).toBeEnabled());
    expect(button.element().getAttribute('aria-pressed')).toBe('true');

    await button.click();
    expect(pinnedOriginals.setFolderPinned).toHaveBeenLastCalledWith('Trips', false);
    await expect.element(button).toHaveAttribute('aria-pressed', 'false');
  });

  test('inside a pinned folder it shows pressed and can’t be clicked', async () => {
    const api = fakeAPI([photo]);
    const { screen } = await renderInLibrary(<PinFolderButton folderId="Trips/Beach" />, {
      api,
      root: HOST_ROOT,
    });
    reportPinned(api, ['Trips']);

    const button = screen.getByRole('button', {
      name: 'Originals Kept on This Mac by a Folder Above',
    });
    await expect.element(button).toHaveAttribute('aria-pressed', 'true');
    await expect.element(button).toBeDisabled();
  });

  test('says why pinning failed until the user has read it', async () => {
    const pinnedOriginals = fakePinnedOriginals();
    pinnedOriginals.setFolderPinned.mockRejectedValueOnce(new Error('The disk is read-only.'));
    const { screen } = await renderInLibrary(<PinFolderButton folderId="Trips" />, {
      pinnedOriginals,
      root: HOST_ROOT,
    });

    await screen.getByRole('button', { name: 'Keep Originals on This Mac' }).click();

    await expect.element(screen.getByText('The disk is read-only.')).toBeVisible();
    await screen.getByRole('button', { name: 'OK' }).click();
    await expect.element(screen.getByText('The disk is read-only.')).not.toBeInTheDocument();
  });
});
