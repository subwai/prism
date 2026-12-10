import type { AppAPI } from '@prism/shared';

function unsubscribe() {
  // Nothing to stop.
}

function unavailable(): Promise<never> {
  return Promise.reject(new Error('No Prism Host in this test.'));
}

/** A fake hosts API with no paired or discovered hosts for component tests. */
export function fakeHosts(): AppAPI['hosts'] {
  return {
    browseFolders: unavailable,
    closePairingWindow: unavailable,
    discoveredHosts: () => Promise.resolve([]),
    getStatus: unavailable,
    listDevices: unavailable,
    localDevice: () =>
      Promise.resolve({
        deviceId: 'test-device',
        deviceName: 'Test Mac',
        fingerprint: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
      }),
    onDiscoveredHostsChange: () => unsubscribe,
    onSavedHostsChange: () => unsubscribe,
    openPairingWindow: unavailable,
    pair: () => Promise.resolve({ error: 'No Prism Host in this test.', kind: 'failed' }),
    removeSavedHost: () => Promise.resolve(),
    renameDevice: unavailable,
    revokeDevice: unavailable,
    savedHosts: () => Promise.resolve([]),
    setLibraryRoot: unavailable,
    startDiscovery: () => Promise.resolve(),
    stopDiscovery: () => Promise.resolve(),
    updateAddresses: unavailable,
    updateDeviceRole: unavailable,
  };
}
