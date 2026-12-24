import { fakeHosts } from '#components/__tests__/fake-hosts';
import { renderInLibrary } from '#components/__tests__/render';
import {
  massChange,
  PRIMARY,
  showMirror,
  SPARE,
  statusOf,
} from '#components/hosts/__tests__/show-mirror';
import { LibraryHostsDialog } from '#components/hosts/library-hosts-dialog';
import { describe, expect, test } from 'vitest';

/** Library Hosts on a host with no library yet, which an owner can make a mirror. */
async function showSpareHost() {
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
  return { hosts, screen };
}

describe('mirror hosts', () => {
  test('an owner makes a host a mirror by picking where its copy goes', async () => {
    const { hosts, screen } = await showSpareHost();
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
      isExistingCopy: false,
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

  test('an owner confirms what happens to a folder that is already a copy', async () => {
    const { hosts, screen } = await showSpareHost();
    await screen.getByRole('button', { name: 'Make Mirror…' }).click();
    const picker = screen.getByRole('dialog', { name: 'Choose where Attic NAS keeps its copy' });
    await picker.getByRole('option', { name: 'Backup' }).click();
    await picker.getByRole('checkbox', { name: /already a copy of this library/u }).click();
    await picker.getByRole('button', { name: 'Continue' }).click();

    const dialog = screen.getByRole('dialog', { name: 'Use This Copy for the Mirror?' });
    await expect.element(dialog.getByText(/change “\/backup” to match/u)).toBeVisible();
    await expect.element(dialog.getByText(/gone for good/u)).toBeVisible();
    expect(hosts.makeMirror).not.toHaveBeenCalled();
    hosts.makeMirror.mockRejectedValueOnce(new Error('It belongs to another mirror.'));
    await dialog.getByRole('button', { name: 'Make Mirror' }).click();
    await expect
      .element(dialog.getByRole('alert'))
      .toHaveTextContent('It belongs to another mirror.');
    await dialog.getByRole('button', { name: 'Make Mirror' }).click();
    expect(hosts.makeMirror).toHaveBeenLastCalledWith({
      hostId: 'host-nas',
      isExistingCopy: true,
      location: '/backup',
      primaryHostId: 'host-win',
    });
    await expect.element(screen.getByText('Mirror host')).toBeVisible();
  });

  test('a mirror says how many files are still to copy, or that it has them all', async () => {
    const first = await showMirror({ hasCompared: true, missingFiles: 1234, problem: null });
    await expect.element(first.copy.getByText('1,234 files still to copy.')).toBeVisible();
    await first.screen.unmount();
    const second = await showMirror({ hasCompared: true, missingFiles: 0, problem: null });
    await expect.element(second.copy.getByText('Every file is copied.')).toBeVisible();
  });

  test('an owner chooses how long the mirror keeps old files', async () => {
    const { copy, hosts, screen } = await showMirror({
      hasCompared: true,
      missingFiles: 0,
      problem: null,
    });
    await copy.getByRole('button', { name: 'Change…' }).click();
    const dialog = screen.getByRole('dialog', { name: /keep replaced and deleted files/u });
    const choice = dialog.getByRole('combobox', { name: 'Keep files for' });
    // Only a shorter time deletes anything.
    await choice.selectOptions('90 days');
    await expect.element(dialog.getByText(/deleted for good/u)).not.toBeInTheDocument();
    await choice.selectOptions('7 days');
    await expect.element(dialog.getByText(/more than 7 days are deleted for good/u)).toBeVisible();
    await dialog.getByRole('button', { name: 'Change' }).click();
    expect(hosts.setKeptDays).toHaveBeenCalledWith({ hostId: 'host-nas', keptDays: 7 });
    await expect.element(copy.getByText(/replaces or deletes for 7 days/u)).toBeVisible();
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
    expect(owner.copy.getByRole('button', { name: 'Allow This Change' }).query()).toBeNull();
  });
});
