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

export const PRIMARY: SavedHost = {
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
export const SPARE: SavedHost = {
  ...PRIMARY,
  displayName: 'Attic NAS',
  fingerprint: 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  hostId: 'host-nas',
  hostRole: 'read-only',
  libraryId: null,
  libraryName: null,
};

export function statusOf(host: SavedHost, role: HostRole): HostStatusInfo {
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
export async function showMirror(
  mirror: Pick<MirrorStatus, 'hasCompared' | 'missingFiles' | 'problem'> & Partial<MirrorStatus>,
  role: SavedHost['role'] = 'owner',
) {
  const host: SavedHost = { ...SPARE, hostRole: 'mirror', libraryId: 'lib-main', role };
  const hosts = fakeHosts({
    devices: { 'host-nas': [], 'host-win': [] },
    mirrors: {
      'host-nas': {
        caughtUpAtMs: null,
        firstMissingFiles: [],
        keptDays: 30,
        lastApplied: null,
        primaryKey: PRIMARY.fingerprint,
        ...mirror,
      },
    },
    saved: [PRIMARY, host],
    statuses: { 'host-nas': statusOf(host, 'mirror'), 'host-win': statusOf(PRIMARY, 'primary') },
  });
  const { screen } = await renderInLibrary(
    <LibraryHostsDialog initialHostId="host-nas" onClose={() => null} />,
    { hosts },
  );
  return { copy: screen.getByRole('region', { name: 'Copy of the library' }), hosts, screen };
}

export function massChange(message: string): MirrorProblemInfo {
  return { approvableThroughSequence: 42, isPrimaryUnreachable: false, message };
}
