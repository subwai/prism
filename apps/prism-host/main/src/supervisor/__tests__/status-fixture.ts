import type { HostControlStatus } from '@prism/host-service/control';
import { IDLE_ACTIVITY } from '@prism/shared';

export function makeStatus(overrides: Partial<HostControlStatus> = {}): HostControlStatus {
  return {
    activity: {
      ...IDLE_ACTIVITY,
      connectedClients: 0,
      packedThumbnails: null,
      snapshotBuilding: false,
      updatedMs: 1_700_000_000_000,
    },
    address: { host: '::', port: 8443 },
    devices: [
      {
        deviceId: 'owner-1',
        lastSeenMs: 1_700_000_000_000,
        name: 'Studio Mac',
        pairedAtMs: 1_700_000_000_000,
        publicKeyFingerprint: 'sha256:owner',
        revokedAtMs: null,
        role: 'owner',
      },
    ],
    diskSpace: { freeBytes: 500_000_000_000, totalBytes: 1_000_000_000_000 },
    fingerprint: 'sha256:host',
    hostId: 'host-1',
    isKeepingAwake: false,
    lanAddresses: ['192.168.1.25'],
    libraryId: 'lib-1',
    libraryOnline: true,
    libraryRootPath: String.raw`D:\Photos`,
    name: 'Home NAS',
    pairingWindow: null,
    pid: 4242,
    prismVersion: '0.20.5',
    publicAddress: null,
    remoteReachability: { kind: 'disabled' },
    restartRequired: false,
    role: 'primary',
    settings: {
      announce: true,
      keepAwake: 'active',
      makeAllThumbnails: false,
      name: 'Home NAS',
      port: 8443,
      remoteAccess: false,
    },
    startedAtMs: 1_700_000_000_000,
    storedThumbnails: { bytes: 1_200_000_000, count: 48_000 },
    ...overrides,
  };
}
