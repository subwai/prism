import { fakeFolder, PHOTOS } from '#components/__tests__/fake-folder';
import { renderApp } from '#components/__tests__/render';
import { viewer } from '#components/viewer/__tests__/open-photo';
import { sendActivity, sendStaleEntries } from '#data/__tests__/fixtures';
import { type FileInfoGroup, IDLE_ACTIVITY } from '@prism/shared';
import { expect, test } from 'vitest';
import { userEvent } from 'vitest/browser';

/** What the worker reads from each photo's file, its name among the fields. */
function fileInfoOf(entryId: string): FileInfoGroup[] {
  return [
    { fields: [{ name: 'File Name', value: entryId }], name: 'System' },
    {
      fields: [
        { name: 'Make', value: 'Canon' },
        { name: 'Model', value: 'Canon EOS R5' },
      ],
      name: 'IFD0',
    },
    { fields: [{ name: 'Exposure Time', value: '1/250' }], name: 'ExifIFD' },
  ];
}

/** The app on its folder of photos, whose worker reads each photo's file info. */
async function renderWithFileInfo() {
  const api = fakeFolder(PHOTOS);
  api.readFileInfo.mockImplementation((entryId) =>
    Promise.resolve({ groups: fileInfoOf(entryId), kind: 'read' }),
  );
  return await renderApp({ api });
}

/** Opens `name` in the preview sheet. */
async function preview(screen: Awaited<ReturnType<typeof renderApp>>['screen'], name: string) {
  await screen.getByRole('option', { name }).click();
  await userEvent.keyboard('[Space]');
  await expect.element(viewer(screen).getByRole('img', { name })).toBeVisible();
}

test("Cmd-I shows the previewed photo's info beside it, and hides it again", async () => {
  const { api, screen } = await renderWithFileInfo();
  await preview(screen, 'landscape.jpg');
  expect(api.readFileInfo).not.toHaveBeenCalled();
  await userEvent.keyboard('{Meta>}i{/Meta}');
  const info = screen.getByRole('complementary', { name: 'Info' });
  await expect.element(info.getByRole('heading', { name: 'landscape.jpg' })).toBeVisible();
  await expect.element(info.getByText('Photo', { exact: true })).toBeVisible();
  await expect.element(info.getByText('Canon EOS R5')).toBeVisible();
  await expect.element(info.getByText('1/250')).toBeVisible();
  await userEvent.keyboard('{Meta>}i{/Meta}');
  await expect.element(info).not.toBeInTheDocument();
});

test('the panel lists the photo’s Lightroom edits, and says which Prism can’t show', async () => {
  const api = fakeFolder(PHOTOS);
  api.readAdjustments.mockImplementation((entryId) =>
    Promise.resolve(
      entryId === 'landscape.jpg'
        ? {
            fields: [{ name: 'Exposure', value: '+0.50' }],
            unsupported: ['AI masks', 'healing spots'],
          }
        : null,
    ),
  );
  const { screen } = await renderApp({ api });
  await preview(screen, 'landscape.jpg');
  await userEvent.keyboard('{Meta>}i{/Meta}');
  const info = screen.getByRole('complementary', { name: 'Info' });
  await expect.element(info.getByRole('heading', { name: 'Lightroom edits' })).toBeVisible();
  await expect.element(info.getByText('+0.50')).toBeVisible();
  await expect
    .element(info.getByText(/can’t show AI masks or healing spots, so this photo may look/u))
    .toBeVisible();
  // The next photo has none, so it has no such section.
  await userEvent.keyboard('{ArrowRight}');
  await expect
    .element(info.getByRole('heading', { name: 'landscape.jpg' }))
    .not.toBeInTheDocument();
  await expect
    .element(info.getByRole('heading', { name: 'Lightroom edits' }))
    .not.toBeInTheDocument();
});

test('the filter narrows the fields, and typing in it never browses to another photo', async () => {
  const { screen } = await renderWithFileInfo();
  await preview(screen, 'landscape.jpg');
  await userEvent.keyboard('{Meta>}i{/Meta}');
  const info = screen.getByRole('complementary', { name: 'Info' });
  await info.getByRole('searchbox', { name: 'Filter fields' }).fill('exposuretime');
  await expect.element(info.getByText('1/250')).toBeVisible();
  await expect.element(info.getByText('Canon EOS R5')).not.toBeInTheDocument();
  await userEvent.keyboard('{ArrowLeft}{ArrowRight}');
  await expect.element(viewer(screen).getByRole('img', { name: 'landscape.jpg' })).toBeVisible();
  await info.getByRole('searchbox', { name: 'Filter fields' }).fill('no such field');
  await expect.element(info.getByText('No fields match.')).toBeVisible();
});

test('the panel follows the filmstrip as it browses, reading each file it stops on', async () => {
  const { api, screen } = await renderWithFileInfo();
  await screen.getByRole('button', { name: 'Filmstrip view' }).click();
  await screen
    .getByRole('listbox', { name: 'Photo filmstrip' })
    .getByRole('option', { name: 'landscape.jpg' })
    .click();
  await viewer(screen).getByRole('button', { name: 'Show info' }).click();
  const info = screen.getByRole('complementary', { name: 'Info' });
  await expect.element(info.getByText('landscape.jpg', { exact: true }).last()).toBeVisible();
  viewer(screen).element().focus();
  await userEvent.keyboard('{ArrowRight}');
  await expect.element(info.getByRole('heading', { name: 'portrait.jpg' })).toBeVisible();
  await expect.element(info.getByText('portrait.jpg', { exact: true }).last()).toBeVisible();
  expect(api.readFileInfo).toHaveBeenLastCalledWith('portrait.jpg');
});

test('a file that changes on disk is read again', async () => {
  const { api, screen } = await renderWithFileInfo();
  await preview(screen, 'landscape.jpg');
  await userEvent.keyboard('{Meta>}i{/Meta}');
  const info = screen.getByRole('complementary', { name: 'Info' });
  await expect.element(info.getByText('Canon EOS R5')).toBeVisible();
  api.readFileInfo.mockResolvedValue({
    groups: [{ fields: [{ name: 'Model', value: 'Canon EOS R6' }], name: 'IFD0' }],
    kind: 'read',
  });
  sendStaleEntries(api, ['landscape.jpg']);
  await expect.element(info.getByText('Canon EOS R6')).toBeVisible();
});

test('while the share is offline, the summary shows and the file says it waits for the share', async () => {
  const { api, screen } = await renderWithFileInfo();
  api.readFileInfo.mockResolvedValue({
    error: 'The share this library is on is offline.',
    kind: 'failed',
  });
  await preview(screen, 'landscape.jpg');
  await userEvent.keyboard('{Meta>}i{/Meta}');
  const info = screen.getByRole('complementary', { name: 'Info' });
  await expect.element(info.getByText('Photo', { exact: true })).toBeVisible();
  sendActivity(api, { ...IDLE_ACTIVITY, offline: true });
  await expect
    .element(info.getByRole('alert'))
    .toHaveTextContent('The share is offline. What the file holds shows once the share is back.');
});
