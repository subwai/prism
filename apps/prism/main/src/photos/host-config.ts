import type { AddFilesResult, HostAddresses, PhotoBackend, SavedHost } from '@prism/shared';
import {
  CHANGE_FORMAT_VERSION,
  type ClientCapabilities,
  HOST_API_VERSION,
  READABLE_NOTE_FORMATS,
  SNAPSHOT_FORMAT_VERSION,
} from '@prism/sync';
import { isIPv6 } from 'node:net';
import {
  array,
  literal,
  maxLength,
  maxValue,
  minValue,
  nonEmpty,
  nullable,
  number,
  object,
  pipe,
  safeInteger,
  safeParse,
  string,
  variant,
} from 'valibot';

const MAX_SHORT_TEXT = 512;
const MAX_PATH_TEXT = 32_768;

const ShortTextSchema = pipe(string(), nonEmpty(), maxLength(MAX_SHORT_TEXT));
const NullableShortTextSchema = nullable(ShortTextSchema);
const PathTextSchema = pipe(string(), nonEmpty(), maxLength(MAX_PATH_TEXT));
const PortSchema = pipe(number(), safeInteger(), minValue(1), maxValue(65_535));

const HostAddressesSchema = object({
  custom: NullableShortTextSchema,
  local: NullableShortTextSchema,
  public: NullableShortTextSchema,
});

/**
 * Whether edits made in a host library go to the host as notes, or why the library is read-only:
 * only an owner's or a member's device edits, and only the library's primary host takes edits.
 */
export type HostEditing = { kind: 'allowed' } | { kind: 'read-only'; reason: string };

/** Whether this computer may edit the library of `host`, as it last saw the host. */
export function hostEditingOf(host: Pick<SavedHost, 'hostRole' | 'role'>): HostEditing {
  if (host.role === 'viewer') {
    return {
      kind: 'read-only',
      reason:
        'This Mac can only view this library. An owner can make it a member in Library Hosts.',
    };
  }
  if (host.hostRole !== 'primary') {
    return {
      kind: 'read-only',
      reason:
        'This host shares the library for viewing. Only the library’s primary host takes edits.',
    };
  }
  return { kind: 'allowed' };
}

/** Another paired host that has the same library, such as a mirror of it. */
export interface OtherHost {
  addresses: HostAddresses;
  displayName: string;
  fingerprint: string;
  hostId: string;
  port: number;
}

/** Configuration sent from main to `host-worker` when opening a paired Prism Host library. */
export interface HostWorkerConfig {
  /** Remembered local, custom, and public addresses for this host. */
  addresses: HostAddresses;
  /** Local 5 GB thumbnail cache directory shared across libraries. */
  cacheDirectory: string;
  /** Path to this host library's standalone SQLite catalog file. */
  catalogFile: string;
  /** Human-readable name of the host. */
  displayName: string;
  /** Whether edits go to the host, as main worked it out from the saved host. */
  editing: HostEditing;
  /** Pinned SHA-256 SPKI fingerprint (`sha256:<hex>`) verified on every TLS handshake. */
  fingerprint: string;
  /** Stable identifier of the paired host. */
  hostId: string;
  /** Path to this computer's client TLS identity JSON file (read-only). */
  identityFile: string;
  /** Stable identifier of the library on the host. */
  libraryId: string;
  /** Display name of the library shown as the sidebar root. */
  libraryName: string;
  /** The hosts to read thumbnails and originals from while this one can't be reached. */
  otherHosts: OtherHost[];
  /** TCP port the host listens on. */
  port: number;
  /** Desktop app version advertised during protocol compatibility checks. */
  prismVersion: string;
}

const HostEditingSchema = variant('kind', [
  object({ kind: literal('allowed') }),
  object({ kind: literal('read-only'), reason: ShortTextSchema }),
]);

const OtherHostSchema = object({
  addresses: HostAddressesSchema,
  displayName: ShortTextSchema,
  fingerprint: ShortTextSchema,
  hostId: ShortTextSchema,
  port: PortSchema,
});

const HostWorkerConfigSchema = object({
  addresses: HostAddressesSchema,
  cacheDirectory: PathTextSchema,
  catalogFile: PathTextSchema,
  displayName: ShortTextSchema,
  editing: HostEditingSchema,
  fingerprint: ShortTextSchema,
  hostId: ShortTextSchema,
  identityFile: PathTextSchema,
  libraryId: ShortTextSchema,
  libraryName: ShortTextSchema,
  otherHosts: array(OtherHostSchema),
  port: PortSchema,
  prismVersion: ShortTextSchema,
});

/**
 * Full RPC surface implemented by `host-worker`: the standard `PhotoBackend`, where to read an
 * original for main's `media://original/` and `media://preview/` streams, adding files the
 * person picked in main's open dialog, and the copies of pinned originals main serves.
 */
export type HostPhotoBackend = PhotoBackend & {
  /** Which host to read the original `entryId` from, or `null` if the catalog doesn't list it. */
  locateOriginal: (entryId: string) => Promise<OriginalPlace | null>;
  /**
   * Adds the photos and videos at `sourcePaths` on this computer into the folder `folderId`, to
   * upload to the primary host; says how many went in and which files it left out.
   */
  addFiles: (folderId: string, sourcePaths: string[]) => Promise<AddFilesResult>;
  /**
   * The copy this Mac keeps of the original `entryId`, if its folder is pinned and a copy is
   * here, and whether it is the version the catalog lists; `null` if there is none.
   */
  pinnedCopy: (entryId: string) => Promise<PinnedCopy | null>;
};

/** Where to read an original: a host, and the number that host's own catalog gives the entry. */
export interface OriginalPlace {
  entry: number;
  hostId: string;
}

/** A copy of an original this Mac keeps, and whether it is the version the catalog lists. */
export interface PinnedCopy {
  file: string;
  isCurrent: boolean;
}

/** Validates and returns a `HostWorkerConfig` sent over the parent IPC port. */
export function parseHostWorkerConfig(value: unknown): HostWorkerConfig {
  const result = safeParse(HostWorkerConfigSchema, value);
  if (!result.success) {
    throw new Error(result.issues[0].message);
  }
  return result.output;
}

const BRACKETED_HOST_PORT = /^\[(?<host>[^\]]+)\](?::(?<port>\d+))?$/u;
const DIGITS_ONLY = /^\d+$/u;
const MAX_PORT = 65_535;

function parseExplicitPort(raw: string): number | null {
  if (!DIGITS_ONLY.test(raw)) {
    return null;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 1 && value <= MAX_PORT ? value : null;
}

/**
 * Formats an IPv4 address, IPv6 literal, or hostname (with optional explicit `:port`, including
 * bracketed `[ipv6]:port`) into an `https://` origin, falling back to `defaultPort`.
 */
function formatHostOrigin(address: string, defaultPort: number): string {
  const trimmed = address.trim();
  if (trimmed.startsWith('[')) {
    const match = BRACKETED_HOST_PORT.exec(trimmed);
    if (match?.groups?.host) {
      const explicitPort =
        match.groups.port === undefined ? null : parseExplicitPort(match.groups.port);
      return `https://[${match.groups.host}]:${explicitPort ?? defaultPort}`;
    }
  }
  if (isIPv6(trimmed)) {
    return `https://[${trimmed}]:${defaultPort}`;
  }
  const firstColon = trimmed.indexOf(':');
  if (firstColon > 0 && firstColon === trimmed.lastIndexOf(':')) {
    const host = trimmed.slice(0, firstColon);
    const explicitPort = parseExplicitPort(trimmed.slice(firstColon + 1));
    if (explicitPort !== null) {
      return `https://${host}:${explicitPort}`;
    }
  }
  return `https://${trimmed}:${defaultPort}`;
}

/** Candidate origins for a host in priority order: local network, custom hostname, public IP. */
export function hostCandidateOrigins(addresses: HostAddresses, port: number): string[] {
  const raw = [addresses.local, addresses.custom, addresses.public];
  const seen = new Set<string>();
  const origins: string[] = [];
  for (const address of raw) {
    if (!address) {
      continue;
    }
    const normalized = address.trim();
    if (normalized.length === 0) {
      continue;
    }
    const origin = formatHostOrigin(normalized, port);
    const dedupeKey = origin.toLowerCase();
    if (seen.has(dedupeKey)) {
      continue;
    }
    seen.add(dedupeKey);
    origins.push(origin);
  }
  return origins;
}

/** Capabilities advertised by this desktop build during host compatibility checks. */
export function buildClientCapabilities(prismVersion: string): ClientCapabilities {
  return {
    apiVersions: [HOST_API_VERSION],
    changeFormats: [CHANGE_FORMAT_VERSION],
    noteFormats: [...READABLE_NOTE_FORMATS],
    prismVersion,
    snapshotFormats: [SNAPSHOT_FORMAT_VERSION],
  };
}
