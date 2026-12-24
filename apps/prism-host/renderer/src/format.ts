import type {
  HostControlStatus,
  HostLogEntry,
  KeepAwakeMode,
  RemoteReachability,
} from '@prism/host-ipc';
import type { DeviceRole } from '@prism/sync';

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'] as const;

/** The roles a device can have, to choose from. */
export const DEVICE_ROLE_OPTIONS: { label: string; value: DeviceRole }[] = [
  { label: 'Owner', value: 'owner' },
  { label: 'Member', value: 'member' },
  { label: 'Viewer', value: 'viewer' },
];

/** Formats a byte count into a human-readable decimal size (e.g. `512.4 GB`). */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  let unitIndex = 0;
  let value = bytes;
  while (value >= 1000 && unitIndex < BYTE_UNITS.length - 1) {
    value /= 1000;
    unitIndex += 1;
  }
  let decimals = 1;
  if (unitIndex === 0 || value >= 100) {
    decimals = 0;
  }
  return `${value.toFixed(decimals)} ${BYTE_UNITS[unitIndex] ?? 'B'}`;
}

/** Says how many thumbnails the host has stored, and their size (e.g. `48,000 stored · 1.2 GB`). */
export function formatStoredThumbnails(stored: HostControlStatus['storedThumbnails']): string {
  return stored && stored.count > 0
    ? `${stored.count.toLocaleString('en-US')} stored · ${formatBytes(stored.bytes)}`
    : 'None stored yet';
}

/** What to call the host's part in keeping its library. */
export function formatHostRole(role: HostControlStatus['role']): string {
  switch (role) {
    case 'read-only': {
      return 'Read-only host';
    }
    case 'primary': {
      return 'Primary host';
    }
    case 'mirror': {
      return 'Mirror host';
    }
    // No default
  }
}

/** Formats remaining time until `expiresAtMs` as `m:ss`, or `"Expired"` once past. */
export function formatCountdown(expiresAtMs: number, nowMs: number): string {
  const remainingSec = Math.ceil((expiresAtMs - nowMs) / 1000);
  if (remainingSec <= 0) {
    return 'Expired';
  }
  const minutes = Math.floor(remainingSec / 60);
  const seconds = remainingSec % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/** Formats a past timestamp as a concise relative string (e.g. `3m ago`) or short date. */
export function formatRelativeTime(timestampMs: number | null, nowMs: number): string {
  if (timestampMs === null) {
    return 'Never';
  }
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 60) {
    return 'Just now';
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return `${diffMin}m ago`;
  }
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) {
    return `${diffHours}h ago`;
  }
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) {
    return `${diffDays}d ago`;
  }
  return new Date(timestampMs).toLocaleDateString();
}

/** Formats a log entry timestamp as local `HH:MM:SS`. */
export function formatLogTime(timestampMs: number): string {
  const date = new Date(timestampMs);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const seconds = String(date.getSeconds()).padStart(2, '0');
  return `${hours}:${minutes}:${seconds}`;
}

/** Plain-English summary of `RemoteReachability` for the Settings tab. */
export interface ReachabilitySummary {
  badge: string;
  detail: string;
  tone: 'accent' | 'neutral' | 'warning';
}

/** Converts a `RemoteReachability` union into a badge label, explanation, and visual tone. */
export function formatRemoteReachability(
  reachability: RemoteReachability,
  publicAddress: string | null,
): ReachabilitySummary {
  switch (reachability.kind) {
    case 'mapped': {
      return {
        badge: `Mapped (${reachability.protocol.toUpperCase()})`,
        detail: publicAddress
          ? `Reachable away from home at ${publicAddress}.`
          : `Port ${reachability.externalPort} mapped on your router.`,
        tone: 'accent',
      };
    }
    case 'ipv6-direct': {
      return {
        badge: 'IPv6 direct',
        detail: `Reachable directly over global IPv6 (${reachability.externalAddress}:${reachability.externalPort}).`,
        tone: 'accent',
      };
    }
    case 'cgnat': {
      return {
        badge: reachability.reason === 'cgnat' ? 'CGNAT detected' : 'Double NAT',
        detail: `Router reported non-public WAN address ${reachability.reportedAddress}; automatic IPv4 forwarding cannot reach the internet.`,
        tone: 'warning',
      };
    }
    case 'unavailable': {
      return {
        badge: 'Unavailable',
        detail: reachability.reason,
        tone: 'warning',
      };
    }
    case 'awaiting-owner': {
      return {
        badge: 'Awaiting owner',
        detail: 'Pair an owner device first before opening an outside router port.',
        tone: 'neutral',
      };
    }
    case 'disabled': {
      return {
        badge: 'Disabled',
        detail: 'Automatic remote access is turned off; only local-network connections are active.',
        tone: 'neutral',
      };
    }
    // No default
  }
}

/** Human-readable label for a keep-awake mode. */
export function formatKeepAwakeLabel(mode: KeepAwakeMode): string {
  switch (mode) {
    case 'off': {
      return 'Off';
    }
    case 'active': {
      return 'While active or clients connected';
    }
    case 'always': {
      return 'Always';
    }
    // No default
  }
}

/** Formats visible log entries into plain-text lines suitable for copying to the clipboard. */
export function formatLogsForClipboard(entries: readonly HostLogEntry[]): string {
  return entries
    .map(
      (entry) =>
        `${new Date(entry.timeMs).toISOString()} [${entry.level.toUpperCase()}] [${entry.category}] ${entry.message}`,
    )
    .join('\n');
}
