import '#renderer/style.css';
import { createFakeTrayApi } from '#renderer/__tests__/fake-tray-api';
import { HostTrayApp } from '#renderer/app';
import { describe, expect, test } from 'vitest';
import { render } from 'vitest-browser-react';

describe('HostTrayApp', () => {
  test('renders Status & Activity tab with live progress, keep-awake badge, and lifecycle controls', async () => {
    const { api } = createFakeTrayApi();
    const screen = await render(<HostTrayApp api={api} />);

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
    const { api } = createFakeTrayApi();
    const screen = await render(<HostTrayApp api={api} />);

    await screen.getByRole('tab', { name: 'Pairing & Devices' }).click();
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
    const { api } = createFakeTrayApi();
    const screen = await render(<HostTrayApp api={api} />);

    await screen.getByRole('tab', { name: 'Settings & Network' }).click();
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
    await screen.getByRole('button', { name: 'Archive' }).click();
    await screen.getByRole('button', { name: 'Use This Folder' }).click();
    expect(api.setLibraryRoot).toHaveBeenCalledWith(String.raw`D:\Photos\Archive`);
    await expect.element(screen.getByText(String.raw`D:\Photos\Archive`)).toBeVisible();
  });

  test('filters live logs by category, copies visible logs, and clears the log view', async () => {
    const { api } = createFakeTrayApi();
    const screen = await render(<HostTrayApp api={api} />);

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
