import type { HostAddressUpdate } from '#photos/host-config';
import { createHostAddressSync } from '#photos/main/host-address-sync';
import { Listeners, type SavedHost } from '@prism/shared';
import { describe, expect, test, vi } from 'vitest';

function makeSavedHost(overrides: Partial<SavedHost> = {}): SavedHost {
  return {
    addresses: { custom: null, local: '192.168.50.253', public: null },
    displayName: 'Home NAS',
    fingerprint: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
    hostId: 'host-primary',
    hostRole: 'primary',
    lastConnectedMs: 1000,
    libraryId: 'lib-1',
    libraryName: 'Photos',
    pairedAtMs: 1000,
    port: 8443,
    role: 'owner',
    ...overrides,
  };
}

describe('createHostAddressSync', () => {
  test('retains mDNS discovery only while offline and cleans up on stop', () => {
    const savedHosts = new Listeners<SavedHost[]>();
    const releases: ReturnType<typeof vi.fn>[] = [];
    const retainDiscovery = vi.fn(() => {
      const release = vi.fn();
      releases.push(release);
      return release;
    });

    const sync = createHostAddressSync({
      initialHosts: [makeSavedHost()],
      onSavedHostsChange: (listener) => savedHosts.add(listener),
      retainDiscovery,
      sendAddressUpdates: vi.fn(),
    });

    expect(retainDiscovery).not.toHaveBeenCalled();

    // Repeated offline notifications only hold one lease.
    sync.setOffline(true);
    sync.setOffline(true);
    expect(retainDiscovery).toHaveBeenCalledTimes(1);
    expect(releases[0]).not.toHaveBeenCalled();

    // Returning online releases the lease immediately.
    sync.setOffline(false);
    expect(releases[0]).toHaveBeenCalledTimes(1);

    // Going offline again acquires a fresh lease, which stop() releases cleanly.
    sync.setOffline(true);
    expect(retainDiscovery).toHaveBeenCalledTimes(2);
    sync.stop();
    expect(releases[1]).toHaveBeenCalledTimes(1);

    // Further calls after stop() are ignored.
    sync.setOffline(true);
    expect(retainDiscovery).toHaveBeenCalledTimes(2);
  });

  test('forwards only actual address or port changes for the library’s own host and mirrors', () => {
    const savedHosts = new Listeners<SavedHost[]>();
    const sent: HostAddressUpdate[][] = [];
    const primary = makeSavedHost();
    const mirror = makeSavedHost({
      addresses: { custom: null, local: '192.168.50.12', public: null },
      displayName: 'Attic Mirror',
      hostId: 'host-mirror',
      hostRole: 'mirror',
    });
    const unrelated = makeSavedHost({
      addresses: { custom: null, local: '192.168.50.99', public: null },
      displayName: 'Other Library Host',
      hostId: 'host-other',
    });

    const sync = createHostAddressSync({
      initialHosts: [primary, mirror],
      onSavedHostsChange: (listener) => savedHosts.add(listener),
      retainDiscovery: () => vi.fn(),
      sendAddressUpdates: (updates) => sent.push(updates),
    });

    // Metadata-only changes and unrelated host IP changes produce no worker message.
    savedHosts.tell([
      { ...primary, lastConnectedMs: 9999 },
      mirror,
      { ...unrelated, addresses: { ...unrelated.addresses, local: '192.168.50.100' } },
    ]);
    expect(sent).toEqual([]);

    // Primary's LAN IP changes via mDNS -> forwarded once.
    const primaryMoved = {
      ...primary,
      addresses: { ...primary.addresses, local: '192.168.50.108' },
    };
    savedHosts.tell([primaryMoved, mirror]);
    expect(sent).toEqual([
      [{ addresses: primaryMoved.addresses, hostId: 'host-primary', port: 8443 }],
    ]);

    // Repeating the same list sends nothing.
    savedHosts.tell([primaryMoved, mirror]);
    expect(sent).toHaveLength(1);

    // Mirror port changes -> forwarded.
    const mirrorMoved = { ...mirror, port: 9443 };
    savedHosts.tell([primaryMoved, mirrorMoved]);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual([
      { addresses: mirrorMoved.addresses, hostId: 'host-mirror', port: 9443 },
    ]);

    // After stop(), saved-host changes are no longer forwarded.
    sync.stop();
    savedHosts.tell([
      { ...primaryMoved, addresses: { ...primaryMoved.addresses, local: '192.168.50.200' } },
    ]);
    expect(sent).toHaveLength(2);
  });
});
