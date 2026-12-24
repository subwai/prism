import { fakeHosts } from '#components/__tests__/fake-hosts';
import { renderInLibrary } from '#components/__tests__/render';
import { LibraryHostsDialog } from '#components/hosts/library-hosts-dialog';
import type { HostStatusInfo, PairedDeviceInfo, SavedHost } from '@prism/shared';
import { describe, expect, test } from 'vitest';
import { userEvent } from 'vitest/browser';

const OWNER_HOST: SavedHost = {
  addresses: { custom: 'home.example.com', local: '192.168.1.50', public: '203.0.113.20:8443' },
  displayName: 'Windows NAS',
  fingerprint: 'sha256:abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
  hostId: 'host-win',
  hostRole: null,
  lastConnectedMs: 1_700_000_000_000,
  libraryId: 'lib-main',
  libraryName: 'Family Archive',
  pairedAtMs: 1_700_000_000_000,
  port: 8443,
  role: 'owner',
};

const HOST_STATUS: HostStatusInfo = {
  capabilities: {
    apiVersions: [1],
    catalogEpoch: 'epoch-1',
    catalogMigrations: [],
    changeFormats: [1],
    hostRole: 'read-only',
    libraryId: 'lib-main',
    noteFormats: [],
    prismVersion: '0.12.0',
    snapshotFormats: [1],
  },
  catalogEpoch: 'epoch-1',
  diskSpace: { freeBytes: 2_400_000_000_000, totalBytes: 18_100_000_000_000 },
  hostId: 'host-win',
  latestChangeNumber: 420,
  libraryId: 'lib-main',
  libraryOnline: true,
  name: 'Windows NAS',
  pairedDeviceCount: 2,
  pairingOpen: false,
  publicAddress: '203.0.113.20:8443',
  role: 'read-only',
};

const PAIRED_DEVICES: PairedDeviceInfo[] = [
  {
    deviceId: 'test-device',
    lastSeenMs: Date.now() - 60_000,
    name: 'Test Mac',
    pairedAtMs: 1_700_000_000_000,
    publicKeyFingerprint: 'sha256:11111111111111112222222222222222',
    revokedAtMs: null,
    role: 'owner',
  },
  {
    deviceId: 'laptop-2',
    lastSeenMs: Date.now() - 3_600_000,
    name: 'Travel Laptop',
    pairedAtMs: 1_700_000_100_000,
    publicKeyFingerprint: 'sha256:33333333333333334444444444444444',
    revokedAtMs: null,
    role: 'member',
  },
];

function renderOwnerDialog() {
  const hosts = fakeHosts({
    devices: { 'host-win': PAIRED_DEVICES },
    saved: [OWNER_HOST],
    statuses: { 'host-win': HOST_STATUS },
  });
  return renderInLibrary(<LibraryHostsDialog onClose={() => null} />, { hosts }).then(
    ({ screen }) => ({ hosts, screen }),
  );
}

describe('LibraryHostsDialog', () => {
  test('displays live host status and saves custom hostname', async () => {
    const { hosts, screen } = await renderOwnerDialog();

    await expect.element(screen.getByRole('heading', { name: 'Library hosts' })).toBeVisible();
    await expect.element(screen.getByText('2.4 TB free of 18.1 TB')).toBeVisible();
    await expect
      .element(screen.getByRole('region', { name: 'Host status' }).getByText('203.0.113.20:8443'))
      .toBeVisible();
    await expect.element(screen.getByText('This device')).toBeVisible();

    const customInput = screen.getByLabelText('Custom hostname');
    await userEvent.clear(customInput);
    await userEvent.fill(customInput, 'photos.myrouter.net');
    await screen.getByRole('button', { name: 'Save address' }).click();
    expect(hosts.updateAddresses).toHaveBeenCalledWith({
      customAddress: 'photos.myrouter.net',
      hostId: 'host-win',
      port: 8443,
    });
    await expect.element(screen.getByText('Address saved')).toBeVisible();
  });

  test('opens and closes a pairing window with a chosen role', async () => {
    const { hosts, screen } = await renderOwnerDialog();

    await screen.getByLabelText('Role for new device').selectOptions('viewer');
    await screen.getByRole('button', { name: 'Create pairing code' }).click();
    expect(hosts.openPairingWindow).toHaveBeenCalledWith({ hostId: 'host-win', role: 'viewer' });
    await expect.element(screen.getByTestId('pairing-window-code')).toHaveTextContent('K7M9-P4X2');
    await expect.element(screen.getByText(/Grants role: Viewer/u)).toBeVisible();

    await screen.getByRole('button', { name: 'Close window' }).click();
    expect(hosts.closePairingWindow).toHaveBeenCalledWith('host-win');
  });

  test('renames, changes roles, protects the last owner, and revokes paired devices', async () => {
    const { hosts, screen } = await renderOwnerDialog();

    await screen.getByRole('button', { name: 'Rename' }).nth(1).click();
    const renameInput = screen.getByLabelText('New name for Travel Laptop');
    await userEvent.clear(renameInput);
    await userEvent.fill(renameInput, 'MacBook Air');
    await screen.getByRole('button', { name: 'Save' }).click();
    expect(hosts.renameDevice).toHaveBeenCalledWith({
      deviceId: 'laptop-2',
      hostId: 'host-win',
      name: 'MacBook Air',
    });
    await expect.element(screen.getByText('MacBook Air')).toBeVisible();

    await screen.getByLabelText('Role for MacBook Air').selectOptions('viewer');
    expect(hosts.updateDeviceRole).toHaveBeenCalledWith({
      deviceId: 'laptop-2',
      hostId: 'host-win',
      role: 'viewer',
    });

    // Attempting to demote the last owner surfaces clear protection error.
    await screen.getByLabelText('Role for Test Mac').selectOptions('member');
    await expect
      .element(screen.getByRole('alert').getByText(/At least one owner must remain/u))
      .toBeVisible();

    await screen.getByRole('button', { name: 'Revoke' }).nth(1).click();
    await screen.getByRole('button', { name: 'Confirm revoke' }).click();
    expect(hosts.revokeDevice).toHaveBeenCalledWith({
      deviceId: 'laptop-2',
      hostId: 'host-win',
    });
    await expect.element(screen.getByText('MacBook Air')).not.toBeInTheDocument();
  });

  test('hides owner-only controls for viewer role and lets user forget host', async () => {
    const hosts = fakeHosts({
      devices: { 'host-win': PAIRED_DEVICES },
      saved: [{ ...OWNER_HOST, role: 'viewer' }],
      statuses: { 'host-win': HOST_STATUS },
    });

    const { screen } = await renderInLibrary(<LibraryHostsDialog onClose={() => null} />, {
      hosts,
    });

    await expect.element(screen.getByText('2.4 TB free of 18.1 TB')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Create pairing code' }).query()).toBeNull();
    expect(screen.getByRole('button', { name: 'Rename' }).query()).toBeNull();
    expect(screen.getByRole('button', { name: 'Make Primary…' }).query()).toBeNull();

    await screen.getByRole('button', { name: 'Forget host' }).click();
    await screen.getByRole('button', { name: 'Confirm forget' }).click();
    expect(hosts.removeSavedHost).toHaveBeenCalledWith('host-win');
    await expect.element(screen.getByText('No Prism Hosts paired yet')).toBeVisible();
  });

  test('an owner makes a read-only host the library’s primary, after confirming', async () => {
    const { hosts, screen } = await renderOwnerDialog();
    const status = screen.getByRole('region', { name: 'Host status' });
    await expect.element(status.getByText('Read-only host')).toBeVisible();

    await screen.getByRole('button', { name: 'Make Primary…' }).click();
    const confirm = screen.getByRole('dialog', {
      name: 'Make “Windows NAS” the library’s primary?',
    });
    await expect.element(confirm.getByText(/start writing edits into the library/u)).toBeVisible();
    expect(hosts.makePrimary).not.toHaveBeenCalled();
    await confirm.getByRole('button', { exact: true, name: 'Make Primary' }).click();

    expect(hosts.makePrimary).toHaveBeenCalledWith('host-win');
    await expect.element(status.getByText('Primary host')).toBeVisible();
    // Once the library has a primary, nothing offers to make one again.
    expect(screen.getByRole('button', { name: 'Make Primary…' }).query()).toBeNull();
  });

  test('offers Wake Host for offline saved hosts with a saved LAN MAC address and hides it otherwise', async () => {
    const hosts = fakeHosts({
      saved: [
        { ...OWNER_HOST, lanMacAddress: 'a8:a1:59:11:22:33' },
        {
          ...OWNER_HOST,
          displayName: 'Remote Host',
          hostId: 'host-remote',
          lanMacAddress: undefined,
        },
      ],
      statuses: {},
    });

    const { screen } = await renderInLibrary(<LibraryHostsDialog onClose={() => null} />, {
      hosts,
    });

    await expect.element(screen.getByText('Offline')).toBeVisible();
    const wakeButton = screen.getByRole('button', { name: 'Wake Host' });
    await expect.element(wakeButton).toBeVisible();

    await wakeButton.click();
    expect(hosts.wake).toHaveBeenCalledWith('host-win');
    await expect.element(screen.getByRole('status')).toHaveTextContent('Wake packet sent…');

    // Switching to an offline host without a saved LAN MAC address hides the Wake Host button.
    await screen.getByRole('button', { name: /Remote Host/u }).click();
    await expect.element(screen.getByRole('heading', { name: 'Remote Host' })).toBeVisible();
    await expect.element(screen.getByText('Offline')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Wake Host' }).query()).toBeNull();
  });

  test('says a host that refuses this computer is not paired, and pairing again shows it online', async () => {
    const hosts = fakeHosts({
      saved: [{ ...OWNER_HOST, lanMacAddress: 'a8:a1:59:11:22:33' }],
      statusFailures: { 'host-win': { kind: 'not-paired' } },
    });
    const pairedAgain: SavedHost = { ...OWNER_HOST, pairedAtMs: OWNER_HOST.pairedAtMs + 1 };
    hosts.pair.mockImplementation(() => {
      hosts.setStatus('host-win', HOST_STATUS);
      hosts.pushSaved([pairedAgain]);
      return Promise.resolve({ host: pairedAgain, kind: 'paired' });
    });

    const { screen } = await renderInLibrary(<LibraryHostsDialog onClose={() => null} />, {
      hosts,
    });

    await expect.element(screen.getByText('Not paired')).toBeVisible();
    await expect.element(screen.getByText(/no longer accepts this computer/u)).toBeVisible();
    // The host answered, so it is awake: waking it would not help.
    expect(screen.getByRole('button', { name: 'Wake Host' }).query()).toBeNull();

    await screen.getByRole('button', { name: 'Pair again' }).click();
    const pairDialog = screen.getByRole('dialog', { name: 'Pair with Windows NAS' });
    await expect.element(pairDialog.getByText('192.168.1.50:8443')).toBeVisible();
    await userEvent.fill(pairDialog.getByLabelText(/code/iu), 'K7M9-P4X2');
    await pairDialog.getByRole('button', { name: 'Pair host' }).click();

    expect(hosts.pair).toHaveBeenCalledWith(
      expect.objectContaining({ address: '192.168.1.50', code: 'K7M9-P4X2', port: 8443 }),
    );
    await expect.element(screen.getByText('Online'), { interval: 25 }).toBeVisible();
  });

  test('portals out of ancestor title-bar drag regions and scrolls the host details pane', async () => {
    const hosts = fakeHosts({
      devices: { 'host-win': PAIRED_DEVICES },
      saved: [OWNER_HOST],
      statuses: { 'host-win': HOST_STATUS },
    });

    const { screen } = await renderInLibrary(
      <div className="drag" data-testid="title-bar">
        <LibraryHostsDialog onClose={() => null} />
      </div>,
      { hosts },
    );

    const dialog = screen.getByRole('dialog', { name: 'Library hosts' }).element();
    const titleBar = screen.getByTestId('title-bar').element();
    await expect.element(screen.getByRole('heading', { name: 'Paired devices' })).toBeVisible();

    expect(dialog.parentElement).toBe(document.body);
    expect(getComputedStyle(dialog).getPropertyValue('-webkit-app-region')).toBe('no-drag');
    expect(getComputedStyle(titleBar).getPropertyValue('-webkit-app-region')).toBe('no-drag');

    const detailsHeading = screen.getByRole('heading', { name: 'Windows NAS' }).element();
    // Constrain height so the panel overflows regardless of test viewport height.
    (dialog as HTMLElement).style.height = '420px';
    let scroller: HTMLElement | null = detailsHeading.parentElement;
    while (scroller && scroller !== dialog && scroller.scrollHeight <= scroller.clientHeight) {
      scroller = scroller.parentElement;
    }
    expect(scroller).not.toBeNull();
    expect(scroller).not.toBe(dialog);
    if (scroller) {
      expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight);
      // oxlint-disable-next-line id-length -- Vitest's wheel takes x and y.
      await userEvent.wheel(scroller, { delta: { y: 240 } });
      await expect.poll(() => scroller.scrollTop).toBeGreaterThan(0);
    }
  });
});
