import {
  array,
  type InferOutput,
  maxLength,
  minLength,
  minValue,
  nonEmpty,
  nullable,
  number,
  object,
  optional,
  picklist,
  pipe,
  safeInteger,
  string,
} from 'valibot';

/** Current Host API wire version. */
export const HOST_API_VERSION = 1;
/** Current compressed catalog snapshot format version. */
export const SNAPSHOT_FORMAT_VERSION = 1;
/** Current paged catalog change-row format version. */
export const CHANGE_FORMAT_VERSION = 1;
/**
 * The format of a photo's details as one connection's catalog hands them to another's: the
 * `PhotoExif` JSON a catalog keeps, as this build reads it from files. Raise it whenever the
 * details read from a file change shape or meaning, so a receiver never adopts details it would
 * read differently.
 */
export const DETAILS_FORMAT_VERSION = 1;
/** The details formats this build adopts from a hand-over; others are read from the files. */
export const READABLE_DETAILS_FORMATS: readonly number[] = [DETAILS_FORMAT_VERSION];

/** Roles a paired device may hold on a Prism Host. */
export const DEVICE_ROLES = ['owner', 'member', 'viewer'] as const;
export type DeviceRole = (typeof DEVICE_ROLES)[number];

/** Roles a Prism Host itself may hold for a library. */
export const HOST_ROLES = ['primary', 'mirror', 'read-only'] as const;
export type HostRole = (typeof HOST_ROLES)[number];

const MAX_SUPPORTED_VERSIONS = 64;
const MAX_MIGRATIONS = 4096;
const MAX_ID_LENGTH = 256;

const PositiveVersionSchema = pipe(number(), safeInteger(), minValue(1));
const VersionListSchema = pipe(
  array(PositiveVersionSchema),
  minLength(1),
  maxLength(MAX_SUPPORTED_VERSIONS),
);
const OptionalVersionListSchema = pipe(
  array(PositiveVersionSchema),
  maxLength(MAX_SUPPORTED_VERSIONS),
);
const ShortStringSchema = pipe(string(), nonEmpty(), maxLength(MAX_ID_LENGTH));

export const DeviceRoleSchema = picklist(DEVICE_ROLES);
export const HostRoleSchema = picklist(HOST_ROLES);

/**
 * Capabilities a Prism Host publishes during handshake and status checks so clients never guess
 * about protocol or format support.
 */
export const HostCapabilitiesSchema = object({
  apiVersions: VersionListSchema,
  /** Random ID that changes whenever the catalog is rebuilt, restored, or rolled back. */
  catalogEpoch: nullable(ShortStringSchema),
  /** Ordered list of catalog migrations applied on the host. */
  catalogMigrations: pipe(array(ShortStringSchema), maxLength(MAX_MIGRATIONS)),
  changeFormats: VersionListSchema,
  /** The role of the device that asked. Left out while pairing, and by older hosts. */
  deviceRole: optional(DeviceRoleSchema),
  hostRole: HostRoleSchema,
  /** Library identity from the root library ID file, or `null` before an owner picks a folder. */
  libraryId: nullable(ShortStringSchema),
  /** Supported edit-note formats; empty on a read-only host. */
  noteFormats: OptionalVersionListSchema,
  prismVersion: ShortStringSchema,
  snapshotFormats: VersionListSchema,
});
export type HostCapabilities = InferOutput<typeof HostCapabilitiesSchema>;

/** The roles that decide whether a device may edit: its own on the host, and the host's. */
export type EditingRoles = Pick<HostCapabilities, 'deviceRole' | 'hostRole'>;

/** Capabilities a Prism client publishes when checking compatibility with a host. */
export const ClientCapabilitiesSchema = object({
  apiVersions: VersionListSchema,
  changeFormats: VersionListSchema,
  noteFormats: OptionalVersionListSchema,
  prismVersion: ShortStringSchema,
  snapshotFormats: VersionListSchema,
});
export type ClientCapabilities = InferOutput<typeof ClientCapabilitiesSchema>;

export type VersionMismatchArea = 'api' | 'snapshot' | 'changes';

export type VersionCompatibility =
  | {
      apiVersion: number;
      changeFormat: number;
      kind: 'compatible';
      /** Highest shared note format, or `null` when either side is read-only. */
      noteFormat: number | null;
      snapshotFormat: number;
    }
  | {
      kind: 'update-client';
      mismatch: VersionMismatchArea;
      reason: string;
    }
  | {
      kind: 'update-host';
      mismatch: VersionMismatchArea;
      reason: string;
    }
  | {
      kind: 'incompatible';
      mismatch: VersionMismatchArea;
      reason: string;
    };

function highestSharedVersion(
  clientVersions: readonly number[],
  hostVersions: readonly number[],
): number | null {
  const hostSet = new Set(hostVersions);
  let best: number | null = null;
  for (const version of clientVersions) {
    if (hostSet.has(version) && (best === null || version > best)) {
      best = version;
    }
  }
  return best;
}

function classifyMismatch(
  area: VersionMismatchArea,
  label: string,
  clientVersions: readonly number[],
  hostVersions: readonly number[],
): Extract<VersionCompatibility, { kind: 'update-client' | 'update-host' | 'incompatible' }> {
  const clientMin = Math.min(...clientVersions);
  const clientMax = Math.max(...clientVersions);
  const hostMin = Math.min(...hostVersions);
  const hostMax = Math.max(...hostVersions);

  if (clientMax < hostMin) {
    return {
      kind: 'update-client',
      mismatch: area,
      reason: `This Prism app is too old for the host's ${label} (app supports up to v${clientMax}; host requires at least v${hostMin}). Update Prism.`,
    };
  }
  if (hostMax < clientMin) {
    return {
      kind: 'update-host',
      mismatch: area,
      reason: `Prism Host is too old for this app's ${label} (host supports up to v${hostMax}; app requires at least v${clientMin}). Update Prism Host.`,
    };
  }
  return {
    kind: 'incompatible',
    mismatch: area,
    reason: `This Prism app and Prism Host share no compatible ${label} version.`,
  };
}

/**
 * Checks whether a client and a host share compatible API, snapshot, and change-row versions.
 * Never guesses on mismatch: reports explicitly whether the client or the host needs an update.
 */
export function checkVersionCompatibility(
  client: ClientCapabilities,
  host: HostCapabilities,
): VersionCompatibility {
  const apiVersion = highestSharedVersion(client.apiVersions, host.apiVersions);
  if (apiVersion === null) {
    return classifyMismatch('api', 'Host API', client.apiVersions, host.apiVersions);
  }

  const snapshotFormat = highestSharedVersion(client.snapshotFormats, host.snapshotFormats);
  if (snapshotFormat === null) {
    return classifyMismatch(
      'snapshot',
      'catalog snapshot format',
      client.snapshotFormats,
      host.snapshotFormats,
    );
  }

  const changeFormat = highestSharedVersion(client.changeFormats, host.changeFormats);
  if (changeFormat === null) {
    return classifyMismatch(
      'changes',
      'catalog changes format',
      client.changeFormats,
      host.changeFormats,
    );
  }

  const noteFormat = highestSharedVersion(client.noteFormats, host.noteFormats);
  return {
    apiVersion,
    changeFormat,
    kind: 'compatible',
    noteFormat,
    snapshotFormat,
  };
}
