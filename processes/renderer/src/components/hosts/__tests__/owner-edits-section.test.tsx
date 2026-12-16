import { fakeHosts } from '#components/__tests__/fake-hosts';
import { renderInLibrary } from '#components/__tests__/render';
import { OwnerEditsSection } from '#components/hosts/owner-edits-section';
import { loadEditsForOwner, loadPairedDevices } from '#data/hosts/host-requests';
import type { EditsForOwner, PairedDeviceInfo } from '@prism/shared';
import { Suspense, useState } from 'react';
import { describe, expect, test } from 'vitest';

const LAPTOP: PairedDeviceInfo = {
  deviceId: 'laptop',
  lastSeenMs: null,
  name: 'Anna’s Laptop',
  pairedAtMs: 1,
  publicKeyFingerprint: 'sha256:00',
  revokedAtMs: null,
  role: 'member',
};

const WAITING: EditsForOwner = {
  edits: [
    {
      decisions: ['apply', 'set-aside'],
      deviceId: 'laptop',
      editKind: 'trash',
      itemCount: 812,
      opId: 'a'.repeat(32),
      waiting: 'too-many-items',
    },
    {
      decisions: ['set-aside'],
      deviceId: 'laptop',
      editKind: 'rate-file',
      itemCount: 1,
      opId: 'b'.repeat(32),
      waiting: 'clock-too-far-ahead',
    },
  ],
  failedDevices: [],
  writing: { kind: 'paused', path: 'Trips/a.jpg', sinceMs: 1000 },
};

/** What the section reads, as the host panel loads it. */
function load() {
  return { devices: loadPairedDevices('host-1'), waiting: loadEditsForOwner('host-1') };
}

/** The section as the host panel shows it, loading again after each change, as the panel does. */
function Section() {
  const [requests, setRequests] = useState(load);
  return (
    <Suspense fallback="Loading">
      <OwnerEditsSection
        hostId="host-1"
        waitingPromise={requests.waiting}
        devicesPromise={requests.devices}
        onReload={() => setRequests(load())}
      />
    </Suspense>
  );
}

describe('what waits on a primary host for an owner', () => {
  test('an owner applies or sets aside each waiting edit, and turns writing back on', async () => {
    const hosts = fakeHosts({ devices: { 'host-1': [LAPTOP] }, ownerEdits: { 'host-1': WAITING } });
    const { screen } = await renderInLibrary(<Section />, { hosts });

    const list = screen.getByRole('list', { name: 'Edits waiting for an owner' });
    await expect.element(list.getByText('Move to Trash from Anna’s Laptop')).toBeVisible();
    await expect
      .element(list.getByText('It moves or renames 812 items, more than 500 at once.'))
      .toBeVisible();
    // An edit held for its clock can only be set aside.
    expect(list.getByRole('button', { name: 'Apply' }).all()).toHaveLength(1);

    await list.getByRole('button', { name: 'Apply' }).click();
    expect(hosts.decideEdit).toHaveBeenCalledWith({
      decision: 'apply',
      hostId: 'host-1',
      opId: 'a'.repeat(32),
    });
    await expect
      .element(list.getByText('Move to Trash from Anna’s Laptop'))
      .not.toBeInTheDocument();

    await expect.element(screen.getByText(/stopped writing into the library/u)).toBeVisible();
    await screen.getByRole('button', { name: 'Turn Writing Back On' }).click();
    expect(hosts.resumeWriting).toHaveBeenCalledWith('host-1');
    await expect
      .element(screen.getByText(/stopped writing into the library/u))
      .not.toBeInTheDocument();
  });

  test('shows nothing when nothing waits', async () => {
    const { screen } = await renderInLibrary(<Section />, { hosts: fakeHosts() });
    await expect.element(screen.getByText('Loading')).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Waiting for an owner' }).query()).toBeNull();
  });
});
