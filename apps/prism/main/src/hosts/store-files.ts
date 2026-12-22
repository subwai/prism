import { DEVICE_ROLES, HOST_ROLES, type SavedHost } from '@prism/shared';
import { MacAddressSchema, normalizeMacAddress } from '@prism/sync';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';
import {
  array,
  type GenericSchema,
  literal,
  maxLength,
  maxValue,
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
  transform,
} from 'valibot';

export const IDENTITY_FILE = 'device-identity.json';
export const SAVED_HOSTS_FILE = 'saved-hosts.json';
export const SAVED_HOSTS_VERSION = 1;

const MAX_HOSTS = 256;
const MAX_TEXT_LENGTH = 512;
const MAX_PEM_LENGTH = 16_384;
const PRIVATE_FILE_MODE = 0o600;

const ShortTextSchema = pipe(string(), nonEmpty(), maxLength(MAX_TEXT_LENGTH));
const NullableShortTextSchema = nullable(ShortTextSchema);
const PortSchema = pipe(number(), safeInteger(), minValue(1), maxValue(65_535));
const NonNegativeIntSchema = pipe(number(), safeInteger(), minValue(0));
const PemSchema = pipe(string(), nonEmpty(), maxLength(MAX_PEM_LENGTH));

export const StoredIdentitySchema = object({
  certificatePem: PemSchema,
  deviceId: ShortTextSchema,
  deviceName: ShortTextSchema,
  fingerprint: ShortTextSchema,
  privateKeyPem: PemSchema,
  publicKeyDerBase64: PemSchema,
});

const HostAddressesSchema = object({
  custom: NullableShortTextSchema,
  local: NullableShortTextSchema,
  public: NullableShortTextSchema,
});

// Hosts saved before Prism remembered the host's role have none, until it is seen again.
const SavedHostRoleSchema = optional(nullable(picklist(HOST_ROLES)), null);
// Hosts saved before Wake-on-LAN support omit `lanMacAddress`; accept absent or null for compatibility.
const SavedLanMacAddressSchema = optional(
  pipe(
    nullable(MacAddressSchema),
    transform((value) => value ?? undefined),
  ),
);

const SavedHostSchema: GenericSchema<unknown, SavedHost> = object({
  addresses: HostAddressesSchema,
  displayName: ShortTextSchema,
  fingerprint: ShortTextSchema,
  hostId: ShortTextSchema,
  hostRole: SavedHostRoleSchema,
  lanMacAddress: SavedLanMacAddressSchema,
  lastConnectedMs: nullable(NonNegativeIntSchema),
  libraryId: NullableShortTextSchema,
  libraryName: NullableShortTextSchema,
  pairedAtMs: NonNegativeIntSchema,
  port: PortSchema,
  role: picklist(DEVICE_ROLES),
});

export const SavedHostsFileSchema = object({
  hosts: pipe(array(SavedHostSchema), maxLength(MAX_HOSTS)),
  version: literal(SAVED_HOSTS_VERSION),
});

function isFileMissingError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

/**
 * Friendly fallback name for this computer when pairing with a host, such as "MacBook.local", or
 * "MacBook.local (dev)" for a development build.
 */
export function defaultDeviceName(options: { isDevelopmentBuild: boolean }): string {
  const computerName = hostname().trim() || 'Prism Desktop';
  const name = options.isDevelopmentBuild ? `${computerName} (dev)` : computerName;
  return name.slice(0, MAX_TEXT_LENGTH);
}

/** Validates and normalizes an optional LAN MAC address before persisting it. */
export function validateSavedMacAddress(value: string | null | undefined): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  const normalized = normalizeMacAddress(value);
  if (normalized === null) {
    throw new Error(`Invalid LAN MAC address: "${value}".`);
  }
  return normalized;
}

/** Returns a defensive copy of a saved host record. */
export function cloneSavedHost(host: SavedHost): SavedHost {
  const { lanMacAddress, ...rest } = host;
  return {
    ...rest,
    addresses: { ...host.addresses },
    ...(lanMacAddress === undefined ? {} : { lanMacAddress }),
  };
}

/**
 * Writes `value` as JSON atomically via a temporary file in the same directory so a crash
 * mid-write never leaves half-written state or corrupts keys.
 */
export async function atomicWriteJson(
  filePath: string,
  value: unknown,
  options: { privateFile?: boolean } = {},
): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${randomUUID()}.tmp`;
  const payload = `${JSON.stringify(value, null, 2)}\n`;
  try {
    await writeFile(tempPath, payload, {
      encoding: 'utf8',
      mode: options.privateFile ? PRIVATE_FILE_MODE : undefined,
    });
    await rename(tempPath, filePath);
  } catch (error) {
    await unlink(tempPath).catch(() => null);
    throw error;
  }
}

/** Reads and parses a JSON file, returning `undefined` only when the file does not exist. */
export async function readJsonFile(filePath: string): Promise<unknown> {
  try {
    const raw = await readFile(filePath, 'utf8');
    return JSON.parse(raw) as unknown;
  } catch (error) {
    if (isFileMissingError(error)) {
      return undefined;
    }
    throw new Error(`Could not read ${path.basename(filePath)}: ${String(error)}`, {
      cause: error,
    });
  }
}
