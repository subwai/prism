import {
  DEVICE_ROLES,
  type DeviceRole,
  type DiscoveredHost,
  formatAddressWithPort,
  type HostAddresses,
  type HostDiskSpace,
  type HostRole,
  mainProcessErrorMessage,
  type SavedHost,
  splitInlinePort,
} from '@prism/shared';

const BYTES_PER_UNIT = 1000;
const SIZE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'] as const;

/** Plain-English labels for paired device roles on a Prism Host. */
export const DEVICE_ROLE_LABELS: Record<DeviceRole, string> = {
  member: 'Member',
  owner: 'Owner',
  viewer: 'Viewer',
};

/** The device roles, to choose from in a menu. */
export const DEVICE_ROLE_OPTIONS = DEVICE_ROLES.map((role) => ({
  label: DEVICE_ROLE_LABELS[role],
  value: role,
}));

/** Short descriptions of what each device role may do on a Prism Host. */
export const DEVICE_ROLE_DESCRIPTIONS: Record<DeviceRole, string> = {
  member: 'Can browse the library (and edit once writing hosts arrive).',
  owner: 'Full control: choose the library folder, pair devices, and manage access.',
  viewer: 'Read-only access to browse the library.',
};

/** Plain-English labels for a Prism Host's own library role. */
export const HOST_ROLE_LABELS: Record<HostRole, string> = {
  mirror: 'Mirror host',
  primary: 'Primary host',
  'read-only': 'Read-only host',
};

/** Formats the preferred endpoint saved for a host (local first, then custom, then public). */
export function formatHostEndpoint(host: Pick<SavedHost, 'addresses' | 'port'>): string {
  const address = host.addresses.local ?? host.addresses.custom ?? host.addresses.public;
  if (!address) {
    return `Port ${host.port}`;
  }
  // A learned public address or custom hostname may already include an explicit `:port`.
  if (splitInlinePort(address).inlinePort !== null) {
    return address;
  }
  return formatAddressWithPort(address, host.port);
}

/** Named address entries for showing where Prism tries to reach a host. */
export function hostAddressRows(addresses: HostAddresses): { label: string; value: string }[] {
  const rows: { label: string; value: string }[] = [];
  if (addresses.local) {
    rows.push({ label: 'Local network', value: addresses.local });
  }
  if (addresses.custom) {
    rows.push({ label: 'Custom hostname', value: addresses.custom });
  }
  if (addresses.public) {
    rows.push({ label: 'Learned public address', value: addresses.public });
  }
  return rows;
}

/** Formats byte counts using decimal units (matching macOS Finder and Prism's size displays). */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return '0 B';
  }
  let value = bytes;
  let unit = 0;
  while (value >= BYTES_PER_UNIT && unit < SIZE_UNITS.length - 1) {
    value /= BYTES_PER_UNIT;
    unit += 1;
  }
  let decimals = 1;
  if (unit === 0 || value >= 100) {
    decimals = 0;
  }
  return `${value.toFixed(decimals)} ${SIZE_UNITS[unit] ?? 'B'}`;
}

/** Formats free and total library disk space reported by a Prism Host. */
export function formatDiskSpace(diskSpace: HostDiskSpace): string {
  return `${formatBytes(diskSpace.freeBytes)} free of ${formatBytes(diskSpace.totalBytes)}`;
}

/** Formats how much time remains before a one-time pairing window expires. */
export function formatPairingCountdown(expiresAtMs: number, nowMs: number): string {
  const remainingSeconds = Math.max(0, Math.ceil((expiresAtMs - nowMs) / 1000));
  if (remainingSeconds === 0) {
    return 'Expired';
  }
  const minutes = Math.floor(remainingSeconds / 60);
  const seconds = remainingSeconds % 60;
  if (minutes === 0) {
    return `${seconds}s remaining`;
  }
  return `${minutes}m ${String(seconds).padStart(2, '0')}s remaining`;
}

/** The host a pairing starts from: one heard on the network, or one this computer saved. */
export type PairingTarget = Pick<DiscoveredHost, 'address' | 'displayName' | 'hostId' | 'port'>;

/** The target for pairing a saved host again, at the address Prism tries first. */
export function pairingTargetForSavedHost(host: SavedHost): PairingTarget {
  const address = host.addresses.local ?? host.addresses.custom ?? host.addresses.public ?? '';
  return { address, displayName: host.displayName, hostId: host.hostId, port: host.port };
}

/**
 * Turns a raw error from `hosts.pair` into clear guidance: wrong code, expired/closed pairing
 * window, unreachable host, or exact version-mismatch update instructions.
 */
export function classifyPairingError(rawError: string): string {
  const message = rawError.trim();
  if (!message) {
    return 'Pairing failed. Check the code and try again.';
  }
  // Preserve exact version-mismatch guidance telling the user whether to update Prism or Host.
  if (
    /update prism|incompatible|unsupported.*version|protocol version|api version|snapshot format|change format/iu.test(
      message,
    )
  ) {
    return message;
  }
  if (/expired|no active pairing|pairing.*closed|window.*closed|not open/iu.test(message)) {
    return 'This pairing window has expired or is closed. Open a fresh code on Prism Host or from an owner device and try again.';
  }
  if (/too many|locked|max attempts/iu.test(message)) {
    return 'Too many incorrect pairing attempts. Open a fresh pairing window and try again.';
  }
  if (
    /incorrect.*code|wrong.*code|invalid.*code|confirmation mac|verification failed|pake|key confirmation/iu.test(
      message,
    )
  ) {
    return 'Incorrect pairing code. Check the code shown on Prism Host and try again.';
  }
  if (
    /econnrefused|ehostunreach|enetunreach|enotfound|timed out|timeout|could not connect/iu.test(
      message,
    )
  ) {
    return 'Could not reach Prism Host at that address and port. Check that Prism Host is running and reachable on this network.';
  }
  return message;
}

/** Why a change to a host failed, to show as it is. Says more about keeping one owner. */
export function formatHostActionError(error: unknown): string {
  const message = mainProcessErrorMessage(error).trim();
  if (!message) {
    return 'The host could not complete that change.';
  }
  if (/last owner|at least one owner|only owner/iu.test(message)) {
    return 'At least one owner must remain on this host. Make another device an owner before changing or revoking this one.';
  }
  return message;
}
