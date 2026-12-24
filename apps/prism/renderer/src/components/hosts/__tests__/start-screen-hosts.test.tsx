import { fakeHosts } from '#components/__tests__/fake-hosts';
import { renderInLibrary } from '#components/__tests__/render';
import { StartScreenHosts } from '#components/hosts/start-screen-hosts';
import type { DiscoveredHost, SavedHost } from '@prism/shared';
import { describe, expect, test } from 'vitest';
import { userEvent } from 'vitest/browser';

const DISCOVERED_NAS: DiscoveredHost = {
  address: '192.168.1.42',
  apiVersion: 1,
  displayName: 'Home NAS',
  fingerprint: null,
  hostId: 'host-nas',
  lastSeenMs: 1_700_000_000_000,
  paired: false,
  port: 8443,
};

const NEW_OWNER_HOST: SavedHost = {
  addresses: { custom: null, local: '192.168.1.42', public: null },
  displayName: 'Home NAS',
  fingerprint: 'sha256:111122223333444455556666777788889999aaaabbbbccccddddeeeeffff0000',
  hostId: 'host-nas',
  hostRole: null,
  lastConnectedMs: 1_700_000_000_000,
  libraryId: null,
  libraryName: null,
  pairedAtMs: 1_700_000_000_000,
  port: 8443,
  role: 'owner',
};

describe('start screen hosts and PAKE pairing flow', () => {
  test('starts mDNS discovery on mount, shows live discovered hosts, and stops discovery on unmount', async () => {
    const hosts = fakeHosts();
    const { screen } = await renderInLibrary(<StartScreenHosts />, { hosts });

    await expect.poll(() => hosts.startDiscovery.mock.calls.length).toBe(1);
    await expect
      .element(screen.getByText(/Looking for Prism Hosts on your local network/u))
      .toBeVisible();

    hosts.pushDiscovered([DISCOVERED_NAS]);
    await expect.element(screen.getByText('Home NAS')).toBeVisible();
    await expect.element(screen.getByText('192.168.1.42:8443')).toBeVisible();

    await screen.unmount();
    expect(hosts.stopDiscovery).toHaveBeenCalledTimes(1);
  });

  test('shows clear pairing errors for wrong code, expired window, and version mismatch, then opens host folder picker for first owner', async () => {
    const hosts = fakeHosts({
      discovered: [DISCOVERED_NAS],
      folders: {
        'host-nas:': {
          currentPath: null,
          entries: [{ hasSubfolders: true, name: 'D:\\', path: 'D:\\', readable: true }],
          parentPath: null,
        },
        'host-nas:D:\\': {
          currentPath: 'D:\\',
          entries: [
            { hasSubfolders: true, name: 'Photos', path: String.raw`D:\Photos`, readable: true },
          ],
          parentPath: null,
        },
      },
    });

    const versionError =
      'Prism Host is newer (API v2). Update Prism on this computer before connecting.';
    hosts.pair
      .mockResolvedValueOnce({
        error: 'PAKE key confirmation MAC verification failed',
        kind: 'failed',
      })
      .mockResolvedValueOnce({ error: 'Pairing window expired', kind: 'failed' })
      .mockResolvedValueOnce({ error: versionError, kind: 'failed' })
      .mockResolvedValueOnce({ host: NEW_OWNER_HOST, kind: 'paired' });

    const { screen } = await renderInLibrary(<StartScreenHosts />, { hosts });
    await screen.getByRole('button', { name: 'Pair…' }).click();

    await expect.element(screen.getByRole('heading', { name: 'Pair with Home NAS' })).toBeVisible();
    const codeField = screen.getByLabelText('One-time pairing code');

    await userEvent.fill(codeField, 'BAD1-0000');
    await screen.getByRole('button', { name: 'Pair host' }).click();
    await expect
      .element(screen.getByRole('alert').getByText(/Incorrect pairing code/u))
      .toBeVisible();

    await userEvent.clear(codeField);
    await userEvent.fill(codeField, 'OLD1-0000');
    await screen.getByRole('button', { name: 'Pair host' }).click();
    await expect
      .element(screen.getByRole('alert').getByText(/expired or is closed/u))
      .toBeVisible();

    await userEvent.clear(codeField);
    await userEvent.fill(codeField, 'VER1-0000');
    await screen.getByRole('button', { name: 'Pair host' }).click();
    await expect.element(screen.getByRole('alert').getByText(versionError)).toBeVisible();

    await userEvent.clear(codeField);
    await userEvent.fill(codeField, 'GOOD-4321');
    await screen.getByRole('button', { name: 'Pair host' }).click();

    expect(hosts.pair).toHaveBeenLastCalledWith(
      expect.objectContaining({
        address: '192.168.1.42',
        code: 'GOOD-4321',
        port: 8443,
      }),
    );

    // First-owner pairing with no library yet transitions directly to the host folder picker.
    await expect
      .element(screen.getByRole('heading', { name: 'Choose library folder on Home NAS' }))
      .toBeVisible();
    await screen.getByRole('option', { name: 'D:\\' }).dblClick();
    await screen.getByRole('option', { name: 'Photos' }).click();
    await screen.getByRole('button', { name: 'Use This Folder' }).click();

    expect(hosts.setLibraryRoot).toHaveBeenCalledWith({
      hostId: 'host-nas',
      path: String.raw`D:\Photos`,
    });
  });

  test('supports pairing remotely by custom address and port', async () => {
    const hosts = fakeHosts();
    hosts.pair.mockResolvedValue({
      host: { ...NEW_OWNER_HOST, libraryId: 'lib-1', libraryName: 'Family', role: 'viewer' },
      kind: 'paired',
    });

    const { screen } = await renderInLibrary(<StartScreenHosts />, { hosts });
    await screen.getByRole('button', { name: 'Connect by address…' }).click();

    await userEvent.fill(screen.getByLabelText('Host address'), 'photos.example.com');
    await userEvent.clear(screen.getByLabelText('Port'));
    await userEvent.fill(screen.getByLabelText('Port'), '9443');
    await userEvent.fill(screen.getByLabelText('One-time pairing code'), 'ABCD-9999');
    await userEvent.fill(
      screen.getByLabelText('Custom remote hostname (optional)'),
      'photos.example.com',
    );
    await screen.getByRole('button', { name: 'Pair host' }).click();

    expect(hosts.pair).toHaveBeenCalledWith(
      expect.objectContaining({
        address: 'photos.example.com',
        code: 'ABCD-9999',
        customAddress: 'photos.example.com',
        port: 9443,
      }),
    );
  });
});
