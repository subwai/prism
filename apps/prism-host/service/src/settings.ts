import { debug, errorMessage } from '@prism/shared';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  boolean,
  type InferOutput,
  maxLength,
  maxValue,
  minValue,
  nonEmpty,
  number,
  object,
  optional,
  parse,
  picklist,
  pipe,
  safeInteger,
  safeParse,
  string,
  trim,
} from 'valibot';

const log = debug('host:settings');

/** Persisted user-editable settings file inside the host's private data directory. */
export const HOST_SETTINGS_FILE_NAME = 'host-settings.json';

/** Default sleep-prevention mode when none is configured yet. */
export const DEFAULT_KEEP_AWAKE_MODE: KeepAwakeMode = 'active';

const MAX_HOST_NAME_LENGTH = 128;

/** Sleep-prevention policy: never, only while indexing/serving clients, or always while running. */
export const KeepAwakeModeSchema = picklist(['off', 'active', 'always']);

export type KeepAwakeMode = InferOutput<typeof KeepAwakeModeSchema>;

const HostNameSchema = pipe(string(), trim(), nonEmpty(), maxLength(MAX_HOST_NAME_LENGTH));
const HostPortSchema = pipe(number(), safeInteger(), minValue(0), maxValue(65_535));

/** Validated schema for partial settings stored in `host-settings.json` or sent to the control API. */
export const PersistedHostSettingsSchema = object({
  /** Whether the host announces itself over local-network mDNS. */
  announce: optional(boolean()),
  /** Whether and when the host prevents the machine from sleeping. */
  keepAwake: optional(KeepAwakeModeSchema),
  /** Whether the host makes every thumbnail in the background, or only those a client shows. */
  makeAllThumbnails: optional(boolean()),
  /** Friendly display name advertised to Prism desktop apps. */
  name: optional(HostNameSchema),
  /** Preferred TCP port for the HTTP/2 + mTLS sync server (`0` selects an ephemeral port). */
  port: optional(HostPortSchema),
  /** Whether the host attempts automatic router port forwarding once an owner pairs. */
  remoteAccess: optional(boolean()),
});

/** Partial settings persisted on disk in `host-settings.json`. */
export type PersistedHostSettings = InferOutput<typeof PersistedHostSettingsSchema>;

/** Effective resolved host settings reported by the local control API. */
export interface HostSettings {
  /** Whether local-network mDNS announcing is enabled. */
  announce: boolean;
  /** Active sleep-prevention policy. */
  keepAwake: KeepAwakeMode;
  /** Whether the host makes every thumbnail in the background, or only those a client shows. */
  makeAllThumbnails: boolean;
  /** Current host display name. */
  name: string;
  /** Configured TCP port (may differ from the currently bound port until restart). */
  port: number;
  /** Whether automatic router port forwarding is enabled. */
  remoteAccess: boolean;
}

function isFileNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

/**
 * Reads and validates `host-settings.json` from `dataDir`. Returns `{}` if the file does not exist
 * or cannot be parsed so a malformed settings file never blocks the host service from starting.
 */
export function readHostSettings(dataDir: string): PersistedHostSettings {
  const filePath = path.join(dataDir, HOST_SETTINGS_FILE_NAME);
  let raw: string;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (error) {
    if (!isFileNotFound(error)) {
      log('failed to read %s: %s', filePath, errorMessage(error));
    }
    return {};
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch (error) {
    log('ignoring malformed JSON in %s: %s', filePath, errorMessage(error));
    return {};
  }

  const validated = safeParse(PersistedHostSettingsSchema, parsedJson);
  if (!validated.success) {
    log('ignoring invalid settings in %s', filePath);
    return {};
  }
  return stripUndefinedFields(validated.output);
}

/**
 * Validates and atomically writes `host-settings.json` inside `dataDir` with mode `0o600` using a
 * unique temporary file plus rename so concurrent readers never see half-written JSON.
 */
export function writeHostSettings(
  dataDir: string,
  settings: PersistedHostSettings,
): PersistedHostSettings {
  const validated = stripUndefinedFields(parse(PersistedHostSettingsSchema, settings));
  mkdirSync(dataDir, { recursive: true });
  const filePath = path.join(dataDir, HOST_SETTINGS_FILE_NAME);
  const temporaryPath = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFileSync(temporaryPath, `${JSON.stringify(validated, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporaryPath, filePath);
  } catch (error) {
    rmSync(temporaryPath, { force: true });
    throw error;
  }
  return validated;
}

/** Merges a validated partial update into `host-settings.json` and writes it atomically. */
export function updateHostSettings(
  dataDir: string,
  patch: PersistedHostSettings,
): PersistedHostSettings {
  const validatedPatch = stripUndefinedFields(parse(PersistedHostSettingsSchema, patch));
  const current = readHostSettings(dataDir);
  return writeHostSettings(dataDir, { ...current, ...validatedPatch });
}

function stripUndefinedFields(settings: PersistedHostSettings): PersistedHostSettings {
  const result: PersistedHostSettings = {};
  if (settings.announce !== undefined) {
    result.announce = settings.announce;
  }
  if (settings.keepAwake !== undefined) {
    result.keepAwake = settings.keepAwake;
  }
  if (settings.makeAllThumbnails !== undefined) {
    result.makeAllThumbnails = settings.makeAllThumbnails;
  }
  if (settings.name !== undefined) {
    result.name = settings.name;
  }
  if (settings.port !== undefined) {
    result.port = settings.port;
  }
  if (settings.remoteAccess !== undefined) {
    result.remoteAccess = settings.remoteAccess;
  }
  return result;
}
