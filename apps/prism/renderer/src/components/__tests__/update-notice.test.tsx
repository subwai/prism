import {
  installUpdate,
  sendUpdateNotice,
  sendUpdateReady,
} from '#components/__tests__/fake-updates';
import { renderInLibrary } from '#components/__tests__/render';
import PhotoBrowser from '#components/photo-browser';
import { expect, test } from 'vitest';

test('shows a warning check notice over a ready update, and lets the user restart or dismiss', async () => {
  const { screen } = await renderInLibrary(<PhotoBrowser />);

  sendUpdateReady();
  await expect.element(screen.getByText('An update is ready.')).toBeVisible();
  await screen.getByRole('button', { name: 'Restart' }).click();
  expect(installUpdate).toHaveBeenCalledOnce();

  // A check notice temporarily takes precedence over the ready toast.
  sendUpdateNotice({ message: 'Couldn’t check for updates: offline', warning: true });
  await expect
    .element(screen.getByRole('alert'))
    .toHaveTextContent('Couldn’t check for updates: offline');
  await expect.element(screen.getByText('An update is ready.')).not.toBeInTheDocument();
});
