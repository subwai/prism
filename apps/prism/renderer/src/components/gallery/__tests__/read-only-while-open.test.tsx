import { fakeFolder, PHOTOS } from '#components/__tests__/fake-folder';
import { renderApp } from '#components/__tests__/render';
import { sendActivity } from '#data/__tests__/fixtures';
import { IDLE_ACTIVITY, LIBRARY_COPY_REASON } from '@prism/shared';
import { expect, test } from 'vitest';

test('a folder that is only a copy of a library has its editing grayed out while it is one', async () => {
  const { api, screen } = await renderApp();
  const photo = screen.getByRole('option', { name: 'portrait.jpg' });
  await photo.click();
  const rating = screen.getByRole('group', { name: 'Rating' });
  await expect.element(rating.getByRole('button', { name: '1 star' })).toBeEnabled();

  // Such as when the primary moves to another host while the old one's folder is open.
  sendActivity(api, { ...IDLE_ACTIVITY, readOnlyReason: LIBRARY_COPY_REASON });
  const lockedRating = screen.getByRole('group', { name: 'Rating (read-only)' });
  await expect.element(lockedRating.getByRole('button', { name: '1 star' })).toBeDisabled();
  await expect.element(screen.getByTitle(LIBRARY_COPY_REASON)).toHaveTextContent('Read-only');
  await photo.click({ button: 'right' });
  await expect
    .poll(() => api.showEntryMenu.mock.lastCall)
    .toEqual(['portrait.jpg', { isReadOnly: true, kind: 'image', position: undefined }]);

  sendActivity(api, IDLE_ACTIVITY);
  await expect.element(rating.getByRole('button', { name: '1 star' })).toBeEnabled();
  await expect.element(screen.getByTitle(LIBRARY_COPY_REASON)).not.toBeInTheDocument();
});

test('a library on a host turns editing on once its host becomes the primary', async () => {
  const reason = 'This host shares the library for viewing.';
  const api = fakeFolder(PHOTOS);
  api.openFolder.mockResolvedValue({
    id: '.',
    location: 'network',
    name: 'Family Archive',
    readOnlyReason: reason,
    session: 'test',
    source: { hostId: 'host-1', kind: 'host', libraryId: 'lib-1' },
  });
  const { screen } = await renderApp({ api });
  await screen.getByRole('option', { name: 'portrait.jpg' }).click();
  // Before the worker reports, the library is as it opened.
  await expect.element(screen.getByTitle(reason)).toHaveTextContent('Read-only');

  sendActivity(api, IDLE_ACTIVITY);
  const rating = screen.getByRole('group', { name: 'Rating' });
  await expect.element(rating.getByRole('button', { name: '1 star' })).toBeEnabled();
  await expect.element(screen.getByTitle(reason)).not.toBeInTheDocument();
});
