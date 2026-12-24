import { fakeHosts } from '#components/__tests__/fake-hosts';
import { renderInLibrary } from '#components/__tests__/render';
import { LibraryHostsDialog } from '#components/hosts/library-hosts-dialog';
import type {
  HostRole,
  HostStatusInfo,
  MirrorProblemInfo,
  MirrorStatus,
  SavedHost,
} from '@prism/shared';
import { describe, expect, test } from 'vitest';

const PRIMARY: SavedHost = {
  addresses: { custom: null, local: '192.168.1.50', public: null },
  displayName: 'Windows PC',
  fingerprint: 'sha256:abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
  hostId: 'host-win',
  hostRole: 'primary',
  lastConnectedMs: null,
  libraryId: 'lib-main',
  libraryName: 'Family Archive',
  pairedAtMs: 1_700_000_000_000,
  port: 8443,
  role: 'owner',
};

/** A second host, which has no library of its own yet. */
const SPARE: SavedHost = {
  ...PRIMARY,
  displayName: 'Attic NAS',
  fingerprint: 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  hostId: 'host-nas',
  hostRole: 'read-only',
  libraryId: null,
  libraryName: null,
};

function statusOf(host: SavedHost, role: HostRole): HostStatusInfo {
  return {
    capabilities: {
      apiVersions: [1],
      catalogEpoch: null,
      catalogMigrations: [],
      changeFormats: [1],
      hostRole: role,
      libraryId: host.libraryId,
      noteFormats: [],
      prismVersion: '0.12.0',
      snapshotFormats: [1],
    },
    catalogEpoch: null,
    diskSpace: null,
    hostId: host.hostId,
    latestChangeNumber: 0,
    libraryId: host.libraryId,
    libraryOnline: host.libraryId !== null,
    name: host.displayName,
    pairedDeviceCount: 1,
    pairingOpen: false,
    publicAddress: null,
    role,
  };
}

/** Shows Library Hosts on the Attic NAS, a mirror of the Windows PC unless `mirror` says otherwise. */
async function showMirror(
  mirror: Omit<MirrorStatus, 'primaryKey'> & Partial<MirrorStatus>,
  role: SavedHost['role'] = 'owner',
) {
  const host: SavedHost = { ...SPARE, hostRole: 'mirror', libraryId: 'lib-main', role };
  const hosts = fakeHosts({
    devices: { 'host-nas': [], 'host-win': [] },
    mirrors: { 'host-nas': { primaryKey: PRIMARY.fingerprint, ...mirror } },
    saved: [PRIMARY, host],
    statuses: { 'host-nas': statusOf(host, 'mirror'), 'host-win': statusOf(PRIMARY, 'primary') },
  });
  const { screen } = await renderInLibrary(
    <LibraryHostsDialog initialHostId="host-nas" onClose={() => null} />,
    { hosts },
  );
  return { copy: screen.getByRole('region', { name: 'Copy of the library' }), hosts, screen };
}

function massChange(message: string): MirrorProblemInfo {
  return { approvableThroughSequence: 42, isPrimaryUnreachable: false, message };
}

describe('mirror hosts', () => {
  test('an owner makes a host a mirror by picking where its copy goes', async () => {
    const hosts = fakeHosts({
      devices: { 'host-nas': [] },
      folders: {
        'host-nas:': {
          currentPath: null,
          entries: [{ hasSubfolders: false, name: 'Backup', path: '/backup', readable: true }],
          parentPath: null,
        },
      },
      saved: [PRIMARY, SPARE],
      statuses: { 'host-nas': statusOf(SPARE, 'read-only') },
    });
    const { screen } = await renderInLibrary(
      <LibraryHostsDialog initialHostId="host-nas" onClose={() => null} />,
      { hosts },
    );
    await expect
      .element(screen.getByText(/second copy of “Family Archive” from Windows PC/u))
      .toBeVisible();
    await screen.getByRole('button', { name: 'Make Mirror…' }).click();

    const picker = screen.getByRole('dialog', { name: 'Choose where Attic NAS keeps its copy' });
    await picker.getByRole('option', { name: 'Backup' }).click();
    hosts.makeMirror.mockRejectedValueOnce(new Error('This host can’t reach the primary.'));
    await picker.getByRole('button', { name: 'Make Mirror' }).click();
    await expect
      .element(picker.getByRole('alert'))
      .toHaveTextContent('This host can’t reach the primary.');

    await picker.getByRole('button', { name: 'Make Mirror' }).click();
    expect(hosts.makeMirror).toHaveBeenLastCalledWith({
      hostId: 'host-nas',
      location: '/backup',
      primaryHostId: 'host-win',
    });
    await expect.element(screen.getByText('Mirror host')).toBeVisible();
    await expect.element(screen.getByText(/Finding out which files to copy/u)).toBeVisible();
    // Its folder is the copy's, so nothing offers to change it or to make it a primary.
    await expect
      .element(screen.getByRole('button', { name: /library folder…|Make Primary|Make Mirror/u }))
      .not.toBeInTheDocument();
  });

  test('a mirror says how many files are still to copy, or that it has them all', async () => {
    const first = await showMirror({ hasCompared: true, missingFiles: 1234, problem: null });
    await expect.element(first.copy.getByText('1,234 files still to copy.')).toBeVisible();
    await first.screen.unmount();
    const second = await showMirror({ hasCompared: true, missingFiles: 0, problem: null });
    await expect.element(second.copy.getByText('Every file is copied.')).toBeVisible();
  });

  test('an owner allows a mass change the mirror stopped at', async () => {
    const problem = massChange('Stopped before deleting 812 files.');
    const { copy, hosts } = await showMirror({ hasCompared: true, missingFiles: 0, problem });
    await expect.element(copy.getByText('Stopped before deleting 812 files.')).toBeVisible();
    await copy.getByRole('button', { name: 'Allow This Change' }).click();
    expect(hosts.approveMassChange).toHaveBeenCalledWith({
      hostId: 'host-nas',
      throughSequence: 42,
    });
    await expect.element(copy.getByText('Every file is copied.')).toBeVisible();
  });

  test('only an owner may allow it, and only a mass change can be allowed', async () => {
    const problem = massChange('Stopped.');
    const viewer = await showMirror({ hasCompared: true, missingFiles: 0, problem }, 'viewer');
    await expect.element(viewer.copy.getByText('Stopped.')).toBeVisible();
    expect(viewer.copy.getByRole('button').query()).toBeNull();
    await viewer.screen.unmount();

    const failed = {
      ...massChange('Couldn’t follow the primary.'),
      approvableThroughSequence: null,
    };
    const owner = await showMirror({ hasCompared: false, missingFiles: 0, problem: failed });
    await expect.element(owner.copy.getByText('Couldn’t follow the primary.')).toBeVisible();
    expect(owner.copy.getByRole('button').query()).toBeNull();
  });

  test('an owner tells a mirror that can’t reach its primary where the primary is now', async () => {
    const { copy, hosts } = await showMirror({
      hasCompared: true,
      missingFiles: 0,
      problem: {
        approvableThroughSequence: null,
        isPrimaryUnreachable: true,
        message: 'Can’t reach the primary.',
      },
    });
    await expect.element(copy.getByText(/If the address of Windows PC has changed/u)).toBeVisible();
    hosts.updatePrimaryAddress.mockRejectedValueOnce(new Error('It tried 192.168.1.50.'));
    await copy.getByRole('button', { name: 'Update Address' }).click();
    await expect.element(copy.getByText('It tried 192.168.1.50.')).toBeVisible();

    await copy.getByRole('button', { name: 'Update Address' }).click();
    expect(hosts.updatePrimaryAddress).toHaveBeenLastCalledWith({
      hostId: 'host-nas',
      primaryHostId: 'host-win',
    });
    await expect.element(copy.getByText('Every file is copied.')).toBeVisible();
  });

  test('an owner moves the primary to a mirror that has every file, after confirming', async () => {
    const { copy, hosts, screen } = await showMirror({
      hasCompared: true,
      missingFiles: 0,
      problem: null,
    });
    await copy.getByRole('button', { name: 'Move Primary Here…' }).click();
    const dialog = screen.getByRole('dialog', {
      name: 'Move the library’s primary to “Attic NAS”?',
    });
    await expect.element(dialog.getByText(/Windows PC stops taking edits/u)).toBeVisible();
    expect(hosts.movePrimary).not.toHaveBeenCalled();
    hosts.movePrimary.mockRejectedValueOnce(new Error('The mirror lacks the newest changes.'));
    const confirm = dialog.getByRole('button', { exact: true, name: 'Move Primary Here' });
    await confirm.click();
    await expect.element(dialog.getByText('The mirror lacks the newest changes.')).toBeVisible();

    await confirm.click();
    expect(hosts.movePrimary).toHaveBeenLastCalledWith({
      hostId: 'host-nas',
      primaryHostId: 'host-win',
    });
    await expect.element(screen.getByText('Primary host')).toBeVisible();

    // The old primary says who took over, and doesn't offer to be made one again.
    await screen.getByRole('button', { name: /Windows PC/u }).click();
    await expect.element(screen.getByText(/Attic NAS is this library’s primary/u)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Make Primary…' }).query()).toBeNull();
  });

  test('an owner makes the old primary a mirror, by typing its name', async () => {
    const primary: SavedHost = { ...SPARE, hostRole: 'primary', libraryId: 'lib-main' };
    const oldPrimary: SavedHost = { ...PRIMARY, hostRole: 'read-only' };
    const hosts = fakeHosts({
      devices: { 'host-win': [] },
      saved: [oldPrimary, primary],
      statuses: { 'host-win': statusOf(oldPrimary, 'read-only') },
    });
    const { screen } = await renderInLibrary(
      <LibraryHostsDialog initialHostId="host-win" onClose={() => null} />,
      { hosts },
    );
    await screen.getByRole('button', { name: 'Become Mirror…' }).click();
    const dialog = screen.getByRole('dialog', {
      name: 'Make “Windows PC” a mirror of “Attic NAS”?',
    });
    const confirm = dialog.getByRole('button', { name: 'Become Mirror' });
    await expect.element(confirm).toBeDisabled();
    await dialog.getByRole('textbox', { name: 'Type “Windows PC” to confirm' }).fill('Windows PC');
    await confirm.click();
    expect(hosts.followPrimary).toHaveBeenCalledWith({
      hostId: 'host-win',
      primaryHostId: 'host-nas',
    });
    await expect.element(screen.getByText('Mirror host')).toBeVisible();
  });

  test('an owner has a mirror of the old primary follow the new one', async () => {
    const { copy, hosts } = await showMirror({
      hasCompared: true,
      missingFiles: 0,
      primaryKey: 'sha256:of-the-old-primary',
      problem: { ...massChange('No longer the primary.'), approvableThroughSequence: null },
    });
    await copy.getByRole('button', { name: 'Follow Windows PC' }).click();
    expect(hosts.followPrimary).toHaveBeenCalledWith({
      hostId: 'host-nas',
      primaryHostId: 'host-win',
    });
    await expect.element(copy.getByText(/Finding out which files to copy/u)).toBeVisible();
    expect(copy.getByRole('button', { name: 'Follow Windows PC' }).query()).toBeNull();
  });

  test('only a mirror with every file, to an owner, offers to take over', async () => {
    const move = { name: 'Move Primary Here…' };
    const copying = await showMirror({ hasCompared: true, missingFiles: 3, problem: null });
    await expect.element(copying.copy.getByText('3 files still to copy.')).toBeVisible();
    expect(copying.copy.getByRole('button', move).query()).toBeNull();
    await copying.screen.unmount();

    const complete = { hasCompared: true, missingFiles: 0, problem: null };
    const member = await showMirror(complete, 'member');
    await expect.element(member.copy.getByText('Every file is copied.')).toBeVisible();
    expect(member.copy.getByRole('button', move).query()).toBeNull();
  });
});
