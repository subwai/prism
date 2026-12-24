import { fakeHosts } from '#components/__tests__/fake-hosts';
import { renderInLibrary } from '#components/__tests__/render';
import { LibraryHostsDialog } from '#components/hosts/library-hosts-dialog';
import type { HostStatusInfo, HostStatusResult, PairedDeviceInfo, SavedHost } from '@prism/shared';
import { expect, test } from 'vitest';

const HOST: SavedHost = {
  addresses: { custom: null, local: '192.168.1.50', public: null },
  displayName: 'Windows NAS',
  fingerprint: 'sha256:abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
  hostId: 'host-win',
  hostRole: 'read-only',
  lastConnectedMs: null,
  libraryId: 'lib-main',
  libraryName: 'Family Archive',
  pairedAtMs: 1_700_000_000_000,
  port: 8443,
  role: 'owner',
};

const STATUS: HostStatusInfo = {
  capabilities: {
    apiVersions: [1],
    catalogEpoch: null,
    catalogMigrations: [],
    changeFormats: [1],
    hostRole: 'read-only',
    libraryId: 'lib-main',
    noteFormats: [],
    prismVersion: '0.12.0',
    snapshotFormats: [1],
  },
  catalogEpoch: null,
  diskSpace: { freeBytes: 2_400_000_000_000, totalBytes: 18_100_000_000_000 },
  hostId: 'host-win',
  latestChangeNumber: 0,
  libraryId: 'lib-main',
  libraryOnline: true,
  name: 'Windows NAS',
  pairedDeviceCount: 1,
  pairingOpen: false,
  publicAddress: null,
  role: 'read-only',
};

const LAPTOP: PairedDeviceInfo = {
  deviceId: 'laptop',
  lastSeenMs: null,
  name: 'Travel Laptop',
  pairedAtMs: 1_700_000_000_000,
  publicKeyFingerprint: 'sha256:33333333333333334444444444444444',
  revokedAtMs: null,
  role: 'member',
};

test('a refresh keeps the details in place until the new ones have loaded', async () => {
  const hosts = fakeHosts({
    devices: { 'host-win': [LAPTOP] },
    saved: [HOST],
    statuses: { 'host-win': STATUS },
  });
  const { screen } = await renderInLibrary(<LibraryHostsDialog onClose={() => null} />, {
    hosts,
  });
  await expect.element(screen.getByText('Travel Laptop')).toBeVisible();
  const refreshButton = screen.getByRole('button', { name: 'Refresh' }).element();
  const addresses = screen.getByRole('region', { name: 'Connection addresses' }).element();
  const buttonBefore = refreshButton.getBoundingClientRect();
  const addressesBefore = addresses.getBoundingClientRect();
  const newStatus = Promise.withResolvers<HostStatusResult>();
  hosts.getStatus.mockReturnValueOnce(newStatus.promise);

  await screen.getByRole('button', { name: 'Refresh' }).click();

  await expect.poll(() => refreshButton.querySelector('.animate-spin')).not.toBeNull();
  await expect.element(screen.getByText('2.4 TB free of 18.1 TB')).toBeVisible();
  await expect.element(screen.getByText('Travel Laptop')).toBeVisible();
  expect(refreshButton.getBoundingClientRect()).toEqual(buttonBefore);
  expect(addresses.getBoundingClientRect()).toEqual(addressesBefore);
  // The details may be out of date by now, so nothing in them can be clicked.
  expect(refreshButton.closest('[inert]')).not.toBeNull();

  newStatus.resolve({
    kind: 'online',
    status: {
      ...STATUS,
      diskSpace: { freeBytes: 1_300_000_000_000, totalBytes: 18_100_000_000_000 },
    },
  });
  await expect.element(screen.getByText('1.3 TB free of 18.1 TB')).toBeVisible();
  expect(refreshButton.querySelector('.animate-spin')).toBeNull();
  expect(refreshButton.closest('[inert]')).toBeNull();
});

test('a Mac made an owner sees what waits for one, once the host says so', async () => {
  const member: SavedHost = { ...HOST, hostRole: 'primary', role: 'member' };
  const hosts = fakeHosts({
    ownerEdits: {
      'host-win': { edits: [], failedDevices: [{ detail: 'Disk is full.', deviceId: 'laptop' }] },
    },
    saved: [member],
  });
  // Main saves the role it reads from the host's status, just before it answers.
  hosts.getStatus.mockImplementation(() => {
    hosts.pushSaved([{ ...member, role: 'owner' }]);
    return Promise.resolve({ kind: 'online', status: { ...STATUS, role: 'primary' } });
  });
  const { screen } = await renderInLibrary(<LibraryHostsDialog onClose={() => null} />, {
    hosts,
  });

  await expect.element(screen.getByText(/Disk is full/u)).toBeVisible();
});
