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
import type { SavedHost } from '@prism/shared';
import { describe, expect, test } from 'vitest';

describe('a mirror and its primary', () => {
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

  test('an owner replaces a primary that is gone, after seeing what the mirror lacks', async () => {
    const { copy, hosts, screen } = await showMirror({
      caughtUpAtMs: Date.parse('2026-12-20T10:00:00'),
      firstMissingFiles: ['Trips/beach.jpg'],
      hasCompared: true,
      missingFiles: 1200,
      problem: {
        approvableThroughSequence: null,
        isPrimaryUnreachable: true,
        message: 'Can’t reach the primary.',
      },
    });
    await copy.getByRole('button', { name: 'Replace Primary…' }).click();
    const dialog = screen.getByRole('dialog', {
      name: 'Make “Attic NAS” the primary in place of “Windows PC”?',
    });
    await expect
      .element(dialog.getByText(/last had every change .* on Dec 20, 2026/u))
      .toBeVisible();
    await expect.element(dialog.getByText('1,200 files were never copied:')).toBeVisible();
    await expect.element(dialog.getByText('Trips/beach.jpg')).toBeVisible();
    await expect.element(dialog.getByText('and 1,199 more')).toBeVisible();

    const confirm = dialog.getByRole('button', { exact: true, name: 'Replace Primary' });
    await expect.element(confirm).toBeDisabled();
    await dialog.getByRole('textbox', { name: 'Type “Windows PC” to confirm' }).fill('Windows PC');
    await confirm.click();
    expect(hosts.promoteMirror).toHaveBeenCalledWith({
      hostId: 'host-nas',
      primaryHostId: 'host-win',
    });
    await expect.element(screen.getByText('Primary host')).toBeVisible();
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
