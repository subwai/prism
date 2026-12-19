import { fakeOutbox } from '#components/__tests__/fake-outbox';
import { renderInLibrary } from '#components/__tests__/render';
import { GalleryStatus } from '#components/gallery/gallery-status';
import { AddPhotosButton } from '#components/outbox/add-photos-button';
import { SetAsideEditsDialog } from '#components/outbox/set-aside-edits-dialog';
import { fakeAPI, photo, sendActivity } from '#data/__tests__/fixtures';
import { IDLE_ACTIVITY, type PhotoRoot, type SetAsideEdit } from '@prism/shared';
import { describe, expect, test, vi } from 'vitest';

const HOST_ROOT: Partial<PhotoRoot> = {
  location: 'network',
  name: 'Family Archive',
  source: { hostId: 'host-1', kind: 'host', libraryId: 'lib-1' },
};

const RATING_SET_ASIDE: SetAsideEdit = {
  detail: '“Trips/a.jpg” was changed outside Prism.',
  editKind: 'rate-file',
  opId: '0'.repeat(32),
  path: 'Trips/a.jpg',
  reason: 'changed-outside',
  setAsideMs: 1000,
};
const RENAME_SET_ASIDE: SetAsideEdit = {
  detail: '“Trips/b.jpg” isn’t there any more.',
  editKind: 'rename-file',
  opId: '1'.repeat(32),
  path: 'Trips/b.jpg',
  reason: 'missing',
  setAsideMs: 2000,
};

describe('the outbox of a library on a host', () => {
  test('the activity panel says what waits to reach the host, and opens the edits it set aside', async () => {
    const api = fakeAPI([photo]);
    const outbox = fakeOutbox({ setAside: [RATING_SET_ASIDE] });
    const { screen } = await renderInLibrary(
      <GalleryStatus
        mode="filmstrip"
        trail={[{ id: '.', name: 'Family Archive' }]}
        pending={false}
        state={{ count: 12, loading: false, unread: 0, unsupported: 0 }}
        selected={null}
        size={160}
        onSize={() => null}
      />,
      { api, outbox, root: HOST_ROOT },
    );

    sendActivity(api, {
      ...IDLE_ACTIVITY,
      outbox: {
        setAsideEdits: 1,
        wait: { itemCount: 812, kind: 'waiting-for-owner' },
        waitingAddBytes: 12_500_000,
        waitingAdds: 3,
        waitingEdits: 2,
      },
    });

    const indicator = screen.getByRole('button', { name: '12 photos' });
    const popoverId = indicator.element().getAttribute('interestfor') ?? '';
    const popover = document.querySelector<HTMLElement>(`[id="${popoverId}"]`);
    await vi.waitFor(() => {
      expect(popover?.textContent).toContain(
        'Edits to send2 waiting · An owner must confirm 812 items',
      );
    });
    expect(popover?.textContent).toContain('1 set aside by the host');
    expect(popover?.textContent).toContain('Photos to upload3 · 12.5 MB');

    popover?.querySelector<HTMLButtonElement>('button')?.click();
    const dialog = screen.getByRole('dialog', { name: 'Edits the host set aside' });
    await expect.element(dialog.getByText('Rating · Trips/a.jpg')).toBeVisible();
    await expect.element(dialog.getByText(RATING_SET_ASIDE.detail)).toBeVisible();
  });

  test('set-aside edits can be dismissed one at a time or all together', async () => {
    const outbox = fakeOutbox({ setAside: [RATING_SET_ASIDE, RENAME_SET_ASIDE] });
    const onClose = vi.fn();
    const { screen } = await renderInLibrary(<SetAsideEditsDialog onClose={onClose} />, {
      outbox,
      root: HOST_ROOT,
    });
    const list = screen.getByRole('list', { name: 'Set-aside edits' });
    await expect.element(list.getByText('Rename · Trips/b.jpg')).toBeVisible();

    await list.getByRole('button', { name: 'Dismiss' }).first().click();
    expect(outbox.dismissSetAsideEdits).toHaveBeenCalledWith([RATING_SET_ASIDE.opId]);
    await expect.element(list.getByText('Rating · Trips/a.jpg')).not.toBeInTheDocument();

    await screen.getByRole('button', { name: 'Dismiss All' }).click();
    expect(outbox.dismissSetAsideEdits).toHaveBeenLastCalledWith([RENAME_SET_ASIDE.opId]);
    expect(onClose).toHaveBeenCalled();
  });

  test('adding photos asks the main process for the folder shown, and says what it left out', async () => {
    const outbox = fakeOutbox({ added: { added: 2, skipped: ['notes.txt'] } });
    const { screen } = await renderInLibrary(<AddPhotosButton folderId="Trips" />, {
      outbox,
      root: HOST_ROOT,
    });

    await screen.getByRole('button', { name: 'Add Photos…' }).click();

    expect(outbox.addPhotos).toHaveBeenCalledWith('Trips');
    await expect
      .element(screen.getByText('Left out notes.txt: Prism adds only photos and videos.'))
      .toBeVisible();
    await screen.getByRole('button', { name: 'OK' }).click();
    await expect.element(screen.getByText(/Left out/u)).not.toBeInTheDocument();
  });
});
