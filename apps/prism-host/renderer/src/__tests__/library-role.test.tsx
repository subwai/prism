import '#style.css';
import { createFakeHostApi } from '#__tests__/fake-host-api';
import { FINISHED_MIRROR } from '#__tests__/fake-mirror-status';
import { HostApp } from '#app';
import { describe, expect, test, vi } from 'vitest';
import { render } from 'vitest-browser-react';

describe('the host’s role for its library', () => {
  test('makes the host the primary after asking, and says why when it can’t', async () => {
    const { api, updateStatus } = createFakeHostApi();
    vi.mocked(api.makePrimary).mockRejectedValueOnce(new Error('Another host is the primary.'));
    const screen = await render(<HostApp api={api} />);

    await screen.getByRole('tab', { name: 'Settings' }).click();
    const card = screen.getByRole('region', { name: 'Library role' });
    await expect.element(card.getByText('Primary host')).toBeVisible();
    await expect
      .element(card.getByRole('button', { name: 'Make Primary…' }))
      .not.toBeInTheDocument();

    updateStatus((current) => ({ ...current, role: 'read-only' }));
    await expect.element(card.getByText('Read-only host')).toBeVisible();
    await card.getByRole('button', { name: 'Make Primary…' }).click();
    const dialog = screen.getByRole('dialog');
    expect(api.makePrimary).not.toHaveBeenCalled();
    await dialog.getByRole('button', { name: 'Make Primary' }).click();
    await expect
      .element(dialog.getByRole('alert'))
      .toHaveTextContent('Another host is the primary.');
    await dialog.getByRole('button', { name: 'Make Primary' }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(card.getByText('Primary host')).toBeVisible();
  });

  test('shows how a mirror’s copy is doing, and lets a mass change it stopped at go on', async () => {
    const { api, updateStatus } = createFakeHostApi();
    updateStatus((current) => ({ ...current, role: 'mirror' }));
    const mirror = { ...FINISHED_MIRROR, missingFiles: 1234 };
    vi.mocked(api.getMirrorStatus).mockResolvedValue({
      ...mirror,
      problem: {
        approvableThroughSequence: 41,
        isPrimaryUnreachable: false,
        message: 'The mirror stopped before deleting 800 files.',
      },
    });
    const screen = await render(<HostApp api={api} />);

    const card = screen.getByRole('region', { name: 'Copy of the library' });
    await expect.element(card.getByText('1,234 files still to copy.')).toBeVisible();
    await expect
      .element(card.getByText('The mirror stopped before deleting 800 files.'))
      .toBeVisible();
    vi.mocked(api.getMirrorStatus).mockResolvedValue(mirror);
    await card.getByRole('button', { name: 'Allow This Change' }).click();
    expect(api.approveMassChange).toHaveBeenCalledWith(41);
    await expect.element(card.getByText(/The mirror stopped/u)).not.toBeInTheDocument();

    // Its folder is the one it was given.
    await screen.getByRole('tab', { name: 'Settings' }).click();
    await expect.element(screen.getByText('Mirror host')).toBeVisible();
    await expect
      .element(screen.getByRole('button', { name: 'Choose Folder…' }))
      .not.toBeInTheDocument();
  });

  test('makes the host a mirror from a place, an address and a code', async () => {
    const { api, updateStatus } = createFakeHostApi();
    updateStatus((current) => ({ ...current, role: 'read-only' }));
    vi.mocked(api.makeMirror).mockRejectedValueOnce(new Error('That host isn’t a primary.'));
    const screen = await render(<HostApp api={api} />);

    await screen.getByRole('tab', { name: 'Settings' }).click();
    const card = screen.getByRole('region', { name: 'Library role' });
    await card.getByRole('button', { name: 'Make Mirror…' }).click();
    await expect.element(screen.getByText(/stops sharing the library it has now/u)).toBeVisible();
    await screen.getByRole('option', { name: 'Archive' }).click();
    await screen.getByRole('button', { name: 'Continue' }).click();

    const dialog = screen.getByRole('dialog', { name: 'Connect to the Primary' });
    const makeMirror = dialog.getByRole('button', { name: 'Make Mirror' });
    await dialog.getByLabelText('Primary’s address').fill('my primary');
    await dialog.getByLabelText('Pairing code').fill('ABCD-EFGH');
    await makeMirror.click();
    await expect.element(dialog.getByText('Host addresses cannot contain spaces.')).toBeVisible();
    expect(api.makeMirror).not.toHaveBeenCalled();

    await dialog.getByLabelText('Primary’s address').fill('192.168.1.20');
    await makeMirror.click();
    await expect.element(dialog.getByRole('alert')).toHaveTextContent('That host isn’t a primary.');
    await makeMirror.click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(api.makeMirror).toHaveBeenLastCalledWith({
      code: 'ABCD-EFGH',
      isExistingCopy: false,
      location: String.raw`D:\Photos\Archive`,
      primaryOrigin: 'https://192.168.1.20:8443',
    });
    await expect.element(card.getByText('Mirror host')).toBeVisible();
  });

  test('says what happens to a folder that is already a copy before it takes it', async () => {
    const { api, updateStatus } = createFakeHostApi();
    updateStatus((current) => ({ ...current, role: 'read-only' }));
    const screen = await render(<HostApp api={api} />);

    await screen.getByRole('tab', { name: 'Settings' }).click();
    await screen.getByRole('button', { name: 'Make Mirror…' }).click();
    await screen.getByRole('option', { name: 'Archive' }).click();
    await screen.getByRole('checkbox', { name: /already a copy of the library/u }).click();
    await screen.getByRole('button', { name: 'Continue' }).click();

    const dialog = screen.getByRole('dialog', { name: 'Connect to the Primary' });
    await expect.element(dialog.getByText(/change “D:\\Photos\\Archive” to match/u)).toBeVisible();
    await dialog.getByLabelText('Primary’s address').fill('192.168.1.20');
    await dialog.getByLabelText('Pairing code').fill('ABCD-EFGH');
    await dialog.getByRole('button', { name: 'Make Mirror' }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(api.makeMirror).toHaveBeenCalledWith(expect.objectContaining({ isExistingCopy: true }));
  });

  test('tells a mirror that can’t reach its primary the new address', async () => {
    const { api, updateStatus } = createFakeHostApi();
    updateStatus((current) => ({ ...current, role: 'mirror' }));
    vi.mocked(api.getMirrorStatus).mockResolvedValue({
      ...FINISHED_MIRROR,
      problem: {
        approvableThroughSequence: null,
        isPrimaryUnreachable: true,
        message: 'This host can’t reach the primary.',
      },
    });
    const screen = await render(<HostApp api={api} />);

    const card = screen.getByRole('region', { name: 'Copy of the library' });
    await card.getByLabelText('Primary’s address').fill('photos.example.com:9443');
    vi.mocked(api.getMirrorStatus).mockResolvedValue(FINISHED_MIRROR);
    await card.getByRole('button', { name: 'Update Address' }).click();
    expect(api.changePrimaryAddress).toHaveBeenCalledWith('https://photos.example.com:9443');
    await expect.element(card.getByLabelText('Primary’s address')).not.toBeInTheDocument();
  });

  test('asks about edits that wait for an owner, and hides the card once none do', async () => {
    const { api } = createFakeHostApi();
    vi.mocked(api.getNotesForOwner).mockResolvedValue({
      failedDevices: [{ detail: 'The disk is full.', deviceId: 'owner-1' }],
      questions: [
        {
          decisions: ['apply', 'set-aside'],
          deviceId: 'member-1',
          itemCount: 1200,
          noteKind: 'trash',
          opId: 'op-1',
          sequence: 7,
          waiting: 'too-many-items',
        },
      ],
    });
    const screen = await render(<HostApp api={api} />);

    const card = screen.getByRole('region', { name: 'Waiting for an owner' });
    await expect.element(card.getByText('Move to Trash from Living Room Mac')).toBeVisible();
    await expect.element(card.getByText(/moves or renames 1,200 items/u)).toBeVisible();
    await expect.element(card.getByText('Edits from MacBook Pro failed')).toBeVisible();

    vi.mocked(api.decideNote).mockRejectedValueOnce(new Error('The host holds no such edit.'));
    await card.getByRole('button', { name: 'Set Aside' }).click();
    await expect.element(card.getByRole('alert')).toHaveTextContent('The host holds no such edit.');
    vi.mocked(api.getNotesForOwner).mockResolvedValue({ failedDevices: [], questions: [] });
    await card.getByRole('button', { name: 'Apply' }).click();
    expect(api.decideNote).toHaveBeenLastCalledWith({ decision: 'apply', opId: 'op-1' });
    await expect.element(card).not.toBeInTheDocument();
  });
});
