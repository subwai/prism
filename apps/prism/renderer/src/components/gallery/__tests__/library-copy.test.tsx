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
  sendActivity(api, { ...IDLE_ACTIVITY, isLibraryCopy: true });
  const lockedRating = screen.getByRole('group', { name: 'Rating (read-only)' });
  await expect.element(lockedRating.getByRole('button', { name: '1 star' })).toBeDisabled();
  await expect.element(screen.getByTitle(LIBRARY_COPY_REASON)).toHaveTextContent('Read-only');
  await photo.click({ button: 'right' });
  await expect
    .poll(() => api.showEntryMenu.mock.lastCall)
    .toEqual(['portrait.jpg', { isReadOnly: true, position: undefined }]);

  sendActivity(api, IDLE_ACTIVITY);
  await expect.element(rating.getByRole('button', { name: '1 star' })).toBeEnabled();
  await expect.element(screen.getByTitle(LIBRARY_COPY_REASON)).not.toBeInTheDocument();
});
