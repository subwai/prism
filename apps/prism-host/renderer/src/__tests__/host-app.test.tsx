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

  test('manages pairing window, device rename/revoke errors, and Reset Ownership confirmation dialog', async () => {
    const { api } = createFakeHostApi();
    const screen = await render(<HostApp api={api} />);

    await screen.getByRole('tab', { name: 'Devices' }).click();
    await expect.element(screen.getByText('MacBook Pro')).toBeVisible();

    // Open a pairing window and copy the code.
    await screen.getByRole('button', { name: 'Open Pairing Window' }).click();
    expect(api.openPairingWindow).toHaveBeenCalledWith({ role: 'member' });
    await expect.element(screen.getByTestId('pairing-code')).toHaveTextContent('ABCD-EFGH');

    await screen.getByRole('button', { name: 'Copy Code' }).click();
    expect(api.copyText).toHaveBeenCalledWith('ABCD-EFGH');

    await screen.getByRole('button', { name: 'Close Window' }).click();
    expect(api.closePairingWindow).toHaveBeenCalledOnce();

    // Revoking the last active owner surfaces the API error cleanly.
    const revokeButtons = screen.getByRole('button', { name: 'Revoke' });
    await revokeButtons.first().click();
    await expect
      .element(screen.getByRole('alert'))
      .toHaveTextContent('Cannot revoke the last active owner.');

    // Inline rename of a paired device.
    await screen.getByRole('button', { name: 'Rename' }).first().click();
    const nameInput = screen.getByLabelText('Device name');
    await nameInput.fill('Desk MacBook');
    await screen.getByRole('button', { name: 'Save' }).click();
    expect(api.renameDevice).toHaveBeenCalledWith({ deviceId: 'owner-1', name: 'Desk MacBook' });
    await expect.element(screen.getByText('Desk MacBook')).toBeVisible();

    // Reset Ownership goes through a native confirmation dialog.
    await screen.getByRole('button', { name: 'Reset Ownership…' }).click();
    await expect.element(screen.getByRole('dialog')).toBeVisible();
    await screen.getByRole('button', { name: 'Reset Ownership' }).click();
    expect(api.resetOwnership).toHaveBeenCalledOnce();
    await expect.element(screen.getByTestId('pairing-code')).toHaveTextContent('WXYZ-1234');
    // Revoked owner disappears from the Paired Devices list while the member remains.
    await expect.element(screen.getByText('Paired Devices (1)')).toBeVisible();
    await expect.element(screen.getByText('Desk MacBook')).not.toBeInTheDocument();
  });

  test('saves settings, shows restart banner on port change, and picks library folder via dialog', async () => {
    const { api } = createFakeHostApi();
    const screen = await render(<HostApp api={api} />);

    await screen.getByRole('tab', { name: 'Settings' }).click();
    await expect.element(screen.getByText('192.168.1.42:8443')).toBeVisible();
    await expect.element(screen.getByText('Mapped (UPNP)')).toBeVisible();
    const wakeCard = screen.getByRole('region', { name: 'Wake-on-LAN' });
    await expect.element(wakeCard.getByText('a8:a1:59:11:22:33')).toBeVisible();
    await expect.element(wakeCard.getByText(/Wake on Magic Packet/u)).toBeVisible();
    await expect.element(wakeCard.getByText(/Wake for network access/u)).toBeVisible();

    // Edit host name & port -> triggers global restart banner.
    await screen.getByLabelText('Host Name').fill('Darkroom Host');
    await screen.getByLabelText('Port').fill('9443');
    await screen.getByRole('button', { name: 'Save' }).click();
    expect(api.updateSettings).toHaveBeenCalledWith({ name: 'Darkroom Host', port: 9443 });
    await expect
      .element(screen.getByText('Port settings changed. Restart Prism Host to apply the new port.'))
      .toBeVisible();

    // Toggle Start on Login.
    await screen.getByLabelText(/Start on login/u).click();
    expect(api.setStartOnLogin).toHaveBeenCalledWith(true);

    // Open folder picker dialog, navigate into Archive, and select it.
    await screen.getByRole('button', { name: 'Choose Folder…' }).click();
    await expect.element(screen.getByRole('dialog')).toBeVisible();
    await screen.getByRole('option', { name: 'Archive' }).click();
    await screen.getByRole('button', { name: 'Use This Folder' }).click();
    expect(api.setLibraryRoot).toHaveBeenCalledWith(String.raw`D:\Photos\Archive`);
    await expect.element(screen.getByText(String.raw`D:\Photos\Archive`)).toBeVisible();
  });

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
});
