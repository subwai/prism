import { fakeFrameTV } from '#components/__tests__/fake-frame-tv';
import { renderInLibrary } from '#components/__tests__/render';
import { ShowOnTV } from '#components/frame-tv/show-on-tv';
import { folderSpec } from '#data/urls';
import { runCommand } from '#keyboard/commands';
import { expect, test } from 'vitest';

const HALL = { address: '192.168.1.20', name: 'Hall' };
const SPEC = { ...folderSpec('Trips'), recursive: true };

async function openDialog(options?: Parameters<typeof fakeFrameTV>[0]) {
  const frameTV = fakeFrameTV(options);
  const { screen } = await renderInLibrary(<ShowOnTV folderName="Trips" spec={SPEC} />, {
    frameTV,
  });
  runCommand('showOnTV');
  await expect.element(screen.getByRole('dialog', { name: 'Show on Frame TV' })).toBeVisible();
  return { frameTV, screen };
}

test('shows the view’s photos on a TV it found, says how it goes, and stops', async () => {
  const { frameTV, screen } = await openDialog({ found: [HALL] });
  await screen.getByRole('button', { name: /^Hall/u }).click();
  await screen.getByRole('button', { name: 'Show photos' }).click();
  expect(frameTV.start).toHaveBeenCalledWith({
    folderName: 'Trips',
    intervalMinutes: 15,
    spec: SPEC,
    tv: HALL,
  });
  await expect.element(screen.getByText(/^Hall shows photos from “Trips”/u)).toBeVisible();

  const showing = { folderName: 'Trips', intervalMinutes: 15, kind: 'on', tv: HALL } as const;
  frameTV.emit({ ...showing, problem: null, shownPhoto: 'beach.jpg' });
  await expect.element(screen.getByRole('status')).toHaveTextContent('Now showing beach.jpg');
  frameTV.emit({ ...showing, problem: 'The TV isn’t in art mode.', shownPhoto: 'beach.jpg' });
  await expect.element(screen.getByRole('status')).toHaveTextContent('The TV isn’t in art mode.');

  await screen.getByRole('button', { name: 'Stop' }).click();
  // The TV used last is chosen again.
  await expect.element(screen.getByLabelText('TV’s IP address')).toHaveValue(HALL.address);
});

test('takes a typed address when no TV is found, and says why it could not start', async () => {
  const { frameTV, screen } = await openDialog({
    answer: { error: 'The TV can’t be reached.', kind: 'failed' },
  });
  await expect.element(screen.getByText(/^No Frame TVs found/u)).toBeVisible();
  const show = screen.getByRole('button', { name: 'Show photos' });
  await expect.element(show).toBeDisabled();
  await screen.getByLabelText('TV’s IP address').fill('192.168.1.30');
  await show.click();
  expect(frameTV.start.mock.calls[0]?.[0].tv.address).toBe('192.168.1.30');
  await expect.element(screen.getByRole('alert')).toHaveTextContent('The TV can’t be reached.');
});
