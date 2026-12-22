import type {
  DeviceRole,
  DiscoveredHost,
  HostAddresses,
  HostDiskSpace,
  HostRole,
  SavedHost,
} from '@prism/shared';

/** Default TCP port Prism Host listens on when no port is specified. */
export const DEFAULT_HOST_PORT = 8443;

const MIN_PORT = 1;
const MAX_PORT = 65_535;
const BYTES_PER_UNIT = 1000;
const SIZE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'] as const;

/** Plain-English labels for paired device roles on a Prism Host. */
export const DEVICE_ROLE_LABELS: Record<DeviceRole, string> = {
  member: 'Member',
  owner: 'Owner',
  viewer: 'Viewer',
};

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

/** Result of validating an address and port entered by the user. */
export type ParsedHostAddress =
  | { kind: 'valid'; address: string; port: number }
  | { kind: 'invalid'; error: string };

/**
 * Strips an accidental URL scheme or trailing path from a pasted host address and splits out an
 * inline `:port` when present (preserving unbracketed IPv6 literals).
 */
function splitInlinePort(raw: string): { host: string; inlinePort: string | null } {
  const withoutScheme = raw.replace(/^https?:\/\//iu, '').replace(/\/.*$/u, '');
  if (withoutScheme.startsWith('[')) {
    const closeBracket = withoutScheme.indexOf(']');
    if (closeBracket === -1) {
      return { host: withoutScheme, inlinePort: null };
    }
    const host = withoutScheme.slice(1, closeBracket);
    const rest = withoutScheme.slice(closeBracket + 1);
    if (rest.startsWith(':')) {
      return { host, inlinePort: rest.slice(1) };
    }
    return { host, inlinePort: null };
  }
  const firstColon = withoutScheme.indexOf(':');
  const lastColon = withoutScheme.lastIndexOf(':');
  // Multiple colons without brackets mean a bare IPv6 address with no inline port.
  if (firstColon !== -1 && firstColon === lastColon) {
    return {
      host: withoutScheme.slice(0, lastColon),
      inlinePort: withoutScheme.slice(lastColon + 1),
    };
  }
  return { host: withoutScheme, inlinePort: null };
}

/** Parses and validates a TCP port string, defaulting when `raw` is blank. */
export function parseHostPort(
  raw: string,
  fallback: number = DEFAULT_HOST_PORT,
): { kind: 'valid'; port: number } | { kind: 'invalid'; error: string } {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return { kind: 'valid', port: fallback };
  }
  if (!/^\d+$/u.test(trimmed)) {
    return { error: `Port must be a number between ${MIN_PORT} and ${MAX_PORT}.`, kind: 'invalid' };
  }
  const port = Number(trimmed);
  if (!Number.isSafeInteger(port) || port < MIN_PORT || port > MAX_PORT) {
    return { error: `Port must be between ${MIN_PORT} and ${MAX_PORT}.`, kind: 'invalid' };
  }
  return { kind: 'valid', port };
}

/**
 * Validates a user-entered Prism Host address (hostname, IPv4, IPv6, or `host:port`) and port
 * field. An inline `:port` on the address wins when the separate port field is left blank or at
 * the default.
 */
export function parseHostAddressInput(rawAddress: string, rawPort = ''): ParsedHostAddress {
  const trimmed = rawAddress.trim();
  if (!trimmed) {
    return { error: 'Enter a hostname or IP address for Prism Host.', kind: 'invalid' };
  }
  if (/\s/u.test(trimmed)) {
    return { error: 'Host addresses cannot contain spaces.', kind: 'invalid' };
  }
  const { host, inlinePort } = splitInlinePort(trimmed);
  const cleanHost = host.trim();
  if (!cleanHost) {
    return { error: 'Enter a hostname or IP address for Prism Host.', kind: 'invalid' };
  }
  if (cleanHost.startsWith('[') || cleanHost.includes(']')) {
    return { error: 'Check the brackets around the IPv6 address.', kind: 'invalid' };
  }
  const portText = rawPort.trim();
  const effectivePortText =
    inlinePort !== null && (portText === '' || portText === String(DEFAULT_HOST_PORT))
      ? inlinePort
      : portText;
  const parsedPort = parseHostPort(effectivePortText);
  if (parsedPort.kind === 'invalid') {
    return parsedPort;
  }
  return { address: cleanHost, kind: 'valid', port: parsedPort.port };
}

/** Formats a hostname or IPv4/IPv6 address with its port for display. */
export function formatAddressWithPort(address: string, port: number): string {
  const host = address.includes(':') && !address.startsWith('[') ? `[${address}]` : address;
  return `${host}:${port}`;
}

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

/** Formats errors from device management calls, clarifying last-owner protection. */
export function formatHostActionError(rawError: string): string {
  const message = rawError.trim();
  if (!message) {
    return 'The host could not complete that change.';
  }
  if (/last owner|at least one owner|only owner/iu.test(message)) {
    return 'At least one owner must remain on this host. Make another device an owner before changing or revoking this one.';
  }
  return message;
}
