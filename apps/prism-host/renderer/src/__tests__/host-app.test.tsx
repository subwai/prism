import '#style.css';
import { createFakeHostApi } from '#__tests__/fake-host-api';
import { HostApp } from '#app';
import { describe, expect, test, vi } from 'vitest';
import { render } from 'vitest-browser-react';

describe('HostApp', () => {
  test('renders Status tab with live progress, keep-awake badge, and lifecycle controls', async () => {
    const { api } = createFakeHostApi();
    const screen = await render(<HostApp api={api} />);

    await expect.element(screen.getByText('Prism Host Online')).toBeVisible();
    await expect.element(screen.getByText(String.raw`D:\Photos`)).toBeVisible();
    await expect.element(screen.getByText('12,124 folders · 167,033 items')).toBeVisible();
    await expect.element(screen.getByText('150 / 200')).toBeVisible();
    await expect.element(screen.getByText('120 / 200')).toBeVisible();
    await expect.element(screen.getByText('Keeping Awake')).toBeVisible();
    await expect.element(screen.getByText('420 GB free')).toBeVisible();

    await screen.getByRole('button', { name: 'Stop' }).click();
    expect(api.stopHost).toHaveBeenCalledOnce();
    await expect.element(screen.getByText('Prism Host Stopped')).toBeVisible();
  });

  test('opens, copies, and closes a pairing window', async () => {
    const { api } = createFakeHostApi();
    const screen = await render(<HostApp api={api} />);

    await screen.getByRole('tab', { name: 'Devices' }).click();
    await expect.element(screen.getByText('MacBook Pro')).toBeVisible();

    await screen.getByRole('button', { name: 'Open Pairing Window' }).click();
    expect(api.openPairingWindow).toHaveBeenCalledWith({ role: 'member' });
    await expect.element(screen.getByTestId('pairing-code')).toHaveTextContent('ABCD-EFGH');

    await screen.getByRole('button', { name: 'Copy Code' }).click();
    expect(api.copyText).toHaveBeenCalledWith('ABCD-EFGH');

    await screen.getByRole('button', { name: 'Close Window' }).click();
    expect(api.closePairingWindow).toHaveBeenCalledOnce();
  });

  test('renames devices, blocks revoking the last owner, and resets ownership after confirming', async () => {
    const { api } = createFakeHostApi();
    const screen = await render(<HostApp api={api} />);

    await screen.getByRole('tab', { name: 'Devices' }).click();
    await expect.element(screen.getByText('MacBook Pro')).toBeVisible();

    // Revoking the last active owner surfaces the API error cleanly.
    await screen.getByRole('button', { name: 'Revoke' }).first().click();
    await expect
      .element(screen.getByRole('alert'))
      .toHaveTextContent('Cannot revoke the last active owner.');

    // Inline rename of a paired device.
    await screen.getByRole('button', { name: 'Rename' }).first().click();
    await screen.getByLabelText('Device name').fill('Desk MacBook');
    await screen.getByRole('button', { name: 'Save' }).click();
    expect(api.renameDevice).toHaveBeenCalledWith({ deviceId: 'owner-1', name: 'Desk MacBook' });
    await expect.element(screen.getByText('Desk MacBook')).toBeVisible();

    // Reset Ownership goes through a native confirmation dialog.
    await screen.getByRole('button', { name: 'Reset Ownership…' }).click();
    await expect.element(screen.getByRole('dialog')).toBeVisible();
    await screen.getByRole('button', { name: 'Reset Ownership' }).click();
    expect(api.resetOwnership).toHaveBeenCalledOnce();
    await expect.element(screen.getByTestId('pairing-code')).toHaveTextContent('WXYZ-1234');
    await expect.element(screen.getByText('Paired Devices (1)')).toBeVisible();
    await expect.element(screen.getByText('Desk MacBook')).not.toBeInTheDocument();
  });

  test('saves settings and shows restart banner on port change', async () => {
    const { api } = createFakeHostApi();
    const screen = await render(<HostApp api={api} />);

    await screen.getByRole('tab', { name: 'Settings' }).click();
    await expect.element(screen.getByText('192.168.1.42:8443')).toBeVisible();
    await expect.element(screen.getByText('Mapped (UPNP)')).toBeVisible();
    const wakeCard = screen.getByRole('region', { name: 'Wake-on-LAN' });
    await expect.element(wakeCard.getByText('a8:a1:59:11:22:33')).toBeVisible();
    await expect.element(wakeCard.getByText(/Wake on Magic Packet/u)).toBeVisible();
    await expect.element(wakeCard.getByText(/Wake for network access/u)).toBeVisible();

    await screen.getByLabelText('Host Name').fill('Darkroom Host');
    await screen.getByLabelText('Port').fill('9443');
    await screen.getByRole('button', { name: 'Save' }).click();
    expect(api.updateSettings).toHaveBeenCalledWith({ name: 'Darkroom Host', port: 9443 });
    await expect
      .element(screen.getByText('Port settings changed. Restart Prism Host to apply the new port.'))
      .toBeVisible();

    await screen.getByLabelText(/Start on login/u).click();
    expect(api.setStartOnLogin).toHaveBeenCalledWith(true);
  });

  test('picks a new library folder via dialog', async () => {
    const { api } = createFakeHostApi();
    const screen = await render(<HostApp api={api} />);

    await screen.getByRole('tab', { name: 'Settings' }).click();
    await screen.getByRole('button', { name: 'Choose Folder…' }).click();
    await expect.element(screen.getByRole('dialog')).toBeVisible();
    await screen.getByRole('option', { name: 'Archive' }).click();
    await screen.getByRole('button', { name: 'Use This Folder' }).click();
    expect(api.setLibraryRoot).toHaveBeenCalledWith(String.raw`D:\Photos\Archive`);
    await expect.element(screen.getByText(String.raw`D:\Photos\Archive`)).toBeVisible();
  });

  test('says why the library can’t move to a folder, and stays open to choose another', async () => {
    const { api } = createFakeHostApi();
    const reason = 'Its new folder has to hold the whole library. “Trips/beach.jpg” isn’t there.';
    vi.mocked(api.setLibraryRoot).mockRejectedValue(
      new Error(
        `Error invoking remote method 'host-app:set-library-root': HostControlApiError: ${reason}`,
      ),
    );
    const screen = await render(<HostApp api={api} />);

    await screen.getByRole('tab', { name: 'Settings' }).click();
    await screen.getByRole('button', { name: 'Choose Folder…' }).click();
    const dialog = screen.getByRole('dialog');
    await dialog.getByRole('option', { name: 'Archive' }).click();
    await dialog.getByRole('button', { name: 'Use This Folder' }).click();
    await expect.element(dialog.getByText(reason, { exact: true })).toBeVisible();
  });

  test('makes all thumbnails when told to, and clears the stored ones after asking', async () => {
    const { api } = createFakeHostApi();
    const screen = await render(<HostApp api={api} />);

    await screen.getByRole('tab', { name: 'Settings' }).click();
    await expect.element(screen.getByText('48,000 stored · 1.2 GB')).toBeVisible();
    await screen.getByLabelText('Make all thumbnails in the background').click();
    expect(api.updateSettings).toHaveBeenCalledWith({ makeAllThumbnails: true });

    await screen.getByRole('button', { name: 'Clear Thumbnails…' }).click();
    const dialog = screen.getByRole('dialog');
    await expect.element(dialog.getByText(/starts making them all again/u)).toBeVisible();
    expect(api.clearThumbnails).not.toHaveBeenCalled();
    await dialog.getByRole('button', { name: 'Clear Thumbnails' }).click();
    expect(api.clearThumbnails).toHaveBeenCalledOnce();
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(screen.getByText('None stored yet')).toBeVisible();
  });

  test('says why thumbnails could not be cleared', async () => {
    const { api } = createFakeHostApi();
    vi.mocked(api.clearThumbnails).mockRejectedValue(new Error('The disk is busy.'));
    const screen = await render(<HostApp api={api} />);

    await screen.getByRole('tab', { name: 'Settings' }).click();
    await screen.getByRole('button', { name: 'Clear Thumbnails…' }).click();
    const dialog = screen.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Clear Thumbnails' }).click();
    await expect.element(dialog.getByRole('alert')).toHaveTextContent('The disk is busy.');
  });

  test('filters live logs by category, copies visible logs, and clears the log view', async () => {
    const { api } = createFakeHostApi();
    const screen = await render(<HostApp api={api} />);

    await screen.getByRole('tab', { name: 'Logs' }).click();
    await expect.element(screen.getByText('Prism Host listening on port 8443')).toBeVisible();
    await expect.element(screen.getByText('mDNS query burst throttled')).toBeVisible();
    await expect.element(screen.getByText('Rejected unknown client certificate')).toBeVisible();

    // Filter to auth category only.
    await screen.getByLabelText('Category').selectOptions('auth');
    await expect.element(screen.getByText('Rejected unknown client certificate')).toBeVisible();
    await expect
      .element(screen.getByText('Prism Host listening on port 8443'))
      .not.toBeInTheDocument();

    await screen.getByRole('button', { name: 'Copy Logs' }).click();
    expect(api.copyText).toHaveBeenCalledWith(
      expect.stringContaining('[ERROR] [auth] Rejected unknown client certificate'),
    );

    await screen.getByRole('button', { name: 'Clear View' }).click();
    expect(api.clearLogsView).toHaveBeenCalledOnce();
    await expect.element(screen.getByText('No log entries to show')).toBeVisible();
  });

  test('shows the restart update popup, lets the user restart or dismiss, and surfaces check notices', async () => {
    const { api, sendUpdateNotice, sendUpdateReady } = createFakeHostApi();
    const screen = await render(<HostApp api={api} />);

    sendUpdateReady();
    const updateToast = screen.getByRole('status');
    await expect.element(updateToast.getByText('An update is ready.')).toBeVisible();
    await updateToast.getByRole('button', { name: 'Restart' }).click();
    expect(api.updates.install).toHaveBeenCalledOnce();

    // A check notice temporarily takes precedence over the ready toast.
    sendUpdateNotice({ message: 'Couldn’t check for updates: offline', warning: true });
    await expect
      .element(screen.getByRole('alert'))
      .toHaveTextContent('Couldn’t check for updates: offline');
    await expect.element(screen.getByText('An update is ready.')).not.toBeInTheDocument();
  });

  test('hides the ready update popup when the user chooses Later', async () => {
    const { api, sendUpdateReady } = createFakeHostApi();
    const screen = await render(<HostApp api={api} />);

    sendUpdateReady();
    await expect.element(screen.getByText('An update is ready.')).toBeVisible();
    await screen.getByRole('button', { name: 'Later' }).click();
    expect(api.updates.defer).toHaveBeenCalledOnce();
    await expect.element(screen.getByText('An update is ready.')).not.toBeInTheDocument();
  });
});
