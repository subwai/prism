import type { RemoteReachability } from '#discovery/remote/port-mapper';
import type { StoredThumbnails } from '#library/thumbnails/host-thumbnails';
import type { HostSettings } from '#settings';
import type { DeviceRole, DiskSpace, HostActivity, HostRole, PairedDevice } from '@prism/sync';
import {
  type InferOutput,
  maxLength,
  maxValue,
  minValue,
  nonEmpty,
  number,
  object,
  optional,
  pipe,
  safeInteger,
  string,
} from 'valibot';

/** Discovery file written atomically inside `dataDir` while the local control server is active. */
export const CONTROL_FILE_NAME = 'control.json';

/** Minimum and maximum pairing window duration for local reset-ownership requests. */
const MIN_RESET_WINDOW_TTL_MS = 30_000;
const MAX_RESET_WINDOW_TTL_MS = 30 * 60_000;

/** Severity level of a structured host log entry. */
export type HostLogLevel = 'error' | 'info' | 'warn';

/** Functional category of a structured host log entry. */
export type HostLogCategory =
  | 'auth'
  | 'discovery'
  | 'library'
  | 'remote-access'
  | 'server'
  | 'snapshots';

/** One entry stored in the bounded live host log ring buffer. */
export interface HostLogEntry {
  /** Which host subsystem produced the log entry. */
  category: HostLogCategory;
  /** Monotonically increasing sequence ID starting at 1. */
  id: number;
  /** Severity level of the entry. */
  level: HostLogLevel;
  /** Plain-English summary of the event. */
  message: string;
  /** Wall-clock timestamp in milliseconds since Unix epoch. */
  timeMs: number;
}

/** Validated contents of `<dataDir>/control.json` used by the local desktop app to connect. */
export const ControlFileSchema = object({
  /** OS process ID of the running Prism Host process. */
  pid: pipe(number(), safeInteger(), minValue(1)),
  /** Ephemeral loopback TCP port bound on `127.0.0.1`. */
  port: pipe(number(), safeInteger(), minValue(1), maxValue(65_535)),
  /** Host startup timestamp in milliseconds since Unix epoch. */
  startedAtMs: pipe(number(), safeInteger(), minValue(0)),
  /** Random 256-bit hex bearer token required in `Authorization: Bearer <token>`. */
  token: pipe(string(), nonEmpty(), maxLength(256)),
});

export type ControlFileInfo = InferOutput<typeof ControlFileSchema>;

const ResetWindowTtlSchema = pipe(
  number(),
  safeInteger(),
  minValue(MIN_RESET_WINDOW_TTL_MS),
  maxValue(MAX_RESET_WINDOW_TTL_MS),
);

/** Optional request body for `POST /control/reset-ownership`. */
export const ControlResetOwnershipRequestSchema = object({
  ttlMs: optional(ResetWindowTtlSchema),
});

/** Active pairing window details exposed only on the local loopback control API. */
export interface ControlPairingWindow {
  /** Formatted one-time setup or pairing code (for example `ABCD-EFGH`). */
  code: string;
  /** Expiration timestamp in milliseconds since Unix epoch. */
  expiresAtMs: number;
  /** Maximum pairing attempts before the window locks. */
  maxAttempts: number;
  /** Role granted to the device that completes this pairing window. */
  role: DeviceRole;
}

/** Complete local status snapshot returned by `GET /control/status` and streamed on `/control/events`. */
export interface HostControlStatus {
  /** Live library walk, details, thumbnail, snapshot, and client counts. */
  activity: HostActivity;
  /** Bound bind-host and TCP port of the HTTP/2 + mTLS sync server. */
  address: { host: string; port: number };
  /** All paired devices (active and revoked). */
  devices: PairedDevice[];
  /** Available and total disk space for the library or data folder, if readable. */
  diskSpace: DiskSpace | null;
  /** Host TLS SPKI fingerprint (`sha256:...`). */
  fingerprint: string;
  /** Stable unique host identifier. */
  hostId: string;
  /** Whether the host is currently holding an OS idle-sleep prevention guard. */
  isKeepingAwake: boolean;
  /** Active non-internal IPv4 addresses on this machine. */
  lanAddresses: string[];
  /** Primary LAN MAC address (`xx:xx:xx:xx:xx:xx`) for Wake-on-LAN, or `null` if unavailable. */
  lanMacAddress?: string | null;
  /** Configured library identifier, or `null` before a library root is chosen. */
  libraryId: string | null;
  /** Whether the configured library folder is currently online and readable. */
  libraryOnline: boolean;
  /** Configured library folder path on disk, or `null` before selection. */
  libraryRootPath: string | null;
  /** Friendly display name advertised to Prism desktop apps. */
  name: string;
  /** Details of the currently open pairing window, or `null` when closed. */
  pairingWindow: ControlPairingWindow | null;
  /** OS process ID of the running Prism Host process. */
  pid: number;
  /** Prism release version string built into this host. */
  prismVersion: string;
  /** Externally reachable IP/port string if mapped or direct IPv6, else `null`. */
  publicAddress: string | null;
  /** Detailed remote reachability status from the router port mapper. */
  remoteReachability: RemoteReachability;
  /** True when persisted port settings differ from the currently bound port. */
  restartRequired: boolean;
  /** Host role for its library (`read-only`, `primary`, or `mirror`). */
  role: HostRole;
  /** Effective persisted settings for this host. */
  settings: HostSettings;
  /** Host startup timestamp in milliseconds since Unix epoch. */
  startedAtMs: number;
  /** The thumbnails the host has stored, or `null` while no library is open. */
  storedThumbnails: StoredThumbnails | null;
}

/** Live NDJSON event emitted by `GET /control/events`. */
export type HostControlEvent =
  | { kind: 'status'; status: HostControlStatus }
  | { entry: HostLogEntry; kind: 'log' }
  | { kind: 'heartbeat'; timeMs: number };

/** Response payload for `PUT /control/settings`. */
export interface ControlSettingsUpdateResponse {
  /** True when a port change requires restarting Prism Host to take effect. */
  restartRequired: boolean;
  /** Effective settings after applying the update. */
  settings: HostSettings;
}

/** Response payload for `POST /control/reset-ownership`. */
export interface ControlResetOwnershipResponse {
  /** Fresh one-time owner setup code. */
  code: string;
  /** Expiration timestamp of the fresh setup window in milliseconds. */
  expiresAtMs: number;
  /** Number of previously active owner devices revoked. */
  revokedOwnerCount: number;
}

/** Response payload for making the host a primary or a mirror. */
export interface ControlHostRoleResponse {
  /** The host's role now. */
  hostRole: HostRole;
}

/** Response payload for `POST /control/shutdown`. */
export interface ControlShutdownResponse {
  /** Always `true` once graceful shutdown has been scheduled. */
  shuttingDown: true;
}

/** Loopback control API route paths. */
export const HOST_CONTROL_PATHS = {
  devices: '/control/devices',
  events: '/control/events',
  foldersBrowse: '/control/folders/browse',
  libraryMirror: '/control/library/mirror',
  libraryMirrorApproval: '/control/library/mirror/approval',
  libraryMirrorPrimaryAddress: '/control/library/mirror/primary-address',
  libraryPrimary: '/control/library/primary',
  libraryRoot: '/control/library/root',
  logs: '/control/logs',
  notesDecision: '/control/notes/decision',
  notesForOwner: '/control/notes/owner',
  pairingWindow: '/control/pairing/window',
  resetOwnership: '/control/reset-ownership',
  settings: '/control/settings',
  shutdown: '/control/shutdown',
  status: '/control/status',
  thumbnails: '/control/thumbnails',
} as const;

/** Builds the control API path to rename a paired device. */
export function controlDeviceNamePath(deviceId: string): string {
  return `${HOST_CONTROL_PATHS.devices}/${encodeURIComponent(deviceId)}/name`;
}

/** Builds the control API path to update a paired device's role. */
export function controlDeviceRolePath(deviceId: string): string {
  return `${HOST_CONTROL_PATHS.devices}/${encodeURIComponent(deviceId)}/role`;
}

/** Builds the control API path to revoke a paired device. */
export function controlDeviceRevokePath(deviceId: string): string {
  return `${HOST_CONTROL_PATHS.devices}/${encodeURIComponent(deviceId)}/revoke`;
}
