import { defaultDataFolder } from '#control/default-data-folder';
import {
  DEFAULT_KEEP_AWAKE_MODE,
  type KeepAwakeMode,
  KeepAwakeModeSchema,
  readHostSettings,
} from '#settings';
import type { RenderAcceleration } from '@prism/media';
import { DEFAULT_HOST_PORT, MAX_PORT } from '@prism/shared';
import { homedir } from 'node:os';
import path from 'node:path';
import { safeParse } from 'valibot';

/** Default dual-stack bind address for Prism Host (accepts both IPv6 and IPv4 where supported). */
export const DEFAULT_HOST_BIND = '::';

/**
 * What the Prism Host program does when started:
 * - `serve` runs the host until it is stopped;
 * - `print-version` prints the Prism version the host was built from, then exits;
 * - `reset-ownership` revokes every owner device, then exits. The next start has no owner, so it
 *   shows a new setup code. The installers' reset helpers run it while the host is stopped.
 */
type HostCommand = 'print-version' | 'reset-ownership' | 'serve';

/** Resolved runtime configuration for the Prism Host CLI process. */
export interface HostCliConfig {
  allowedBrowseRoots?: string[];
  announce: boolean;
  command: HostCommand;
  controlDir: string;
  controlServer: boolean;
  dataDir: string;
  host: string;
  keepAwake: KeepAwakeMode;
  makeAllThumbnails: boolean;
  name?: string;
  port: number;
  remoteAccess: boolean;
  /** What runs the edits of the photos the host renders. */
  renderAcceleration: RenderAcceleration;
}

interface ParsedCliOverrides {
  announce?: boolean;
  browseRoots: string[];
  command: HostCommand;
  controlDir?: string;
  controlServer?: boolean;
  dataDir?: string;
  host?: string;
  name?: string;
  port?: number;
  remoteAccess?: boolean;
}

/** Returns the default data directory for Prism Host, which should be on an SSD. */
function defaultHostDataDir(env: NodeJS.ProcessEnv): string {
  return defaultDataFolder({
    env,
    homedir: homedir(),
    names: { linux: 'prism-host', macAndWindows: 'Prism Host' },
    platform: process.platform,
  });
}

function parsePort(rawValue: string): number {
  const parsed = Number(rawValue);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > MAX_PORT) {
    throw new Error(`Invalid port "${rawValue}": expected an integer between 0 and 65535.`);
  }
  return parsed;
}

function parseOptionalBooleanFlag(rawValue: string | undefined): boolean | undefined {
  if (rawValue === undefined) {
    return undefined;
  }
  const normalized = rawValue.trim().toLowerCase();
  if (normalized === '0' || normalized === 'false' || normalized === 'no' || normalized === 'off') {
    return false;
  }
  if (normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on') {
    return true;
  }
  return undefined;
}

function parseOptionalKeepAwake(rawValue: string | undefined): KeepAwakeMode | undefined {
  if (rawValue === undefined || rawValue.trim().length === 0) {
    return undefined;
  }
  const parsed = safeParse(KeepAwakeModeSchema, rawValue.trim().toLowerCase());
  if (!parsed.success) {
    throw new Error(
      `Invalid keep-awake mode "${rawValue}": expected "off", "active", or "always".`,
    );
  }
  return parsed.output;
}

/** Reads `PRISM_GPU`: whether the host may use a graphics card for photo edits. */
function parseRenderAcceleration(rawValue: string | undefined): RenderAcceleration {
  const normalized = rawValue?.trim().toLowerCase() || 'auto';
  if (normalized === 'auto' || normalized === 'cpu') {
    return normalized;
  }
  const isAllowed = parseOptionalBooleanFlag(normalized);
  if (isAllowed === undefined) {
    throw new Error(`Invalid PRISM_GPU "${rawValue}": expected "auto" or "off".`);
  }
  return isAllowed ? 'auto' : 'cpu';
}

function readNextArg(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`Missing value for ${flag}.`);
  }
  return value;
}

function applyCliArg(
  overrides: ParsedCliOverrides,
  argv: readonly string[],
  index: number,
): number {
  const arg = argv[index];
  switch (arg) {
    case '--control-dir': {
      overrides.controlDir = readNextArg(argv, index, '--control-dir');
      return 1;
    }
    case '--data-dir': {
      overrides.dataDir = readNextArg(argv, index, '--data-dir');
      return 1;
    }
    case '--host': {
      overrides.host = readNextArg(argv, index, '--host');
      return 1;
    }
    case '--port': {
      overrides.port = parsePort(readNextArg(argv, index, '--port'));
      return 1;
    }
    case '--name': {
      overrides.name = readNextArg(argv, index, '--name');
      return 1;
    }
    case '--browse-root': {
      overrides.browseRoots.push(readNextArg(argv, index, '--browse-root'));
      return 1;
    }
    case '--no-mdns': {
      overrides.announce = false;
      return 0;
    }
    case '--no-remote-access': {
      overrides.remoteAccess = false;
      return 0;
    }
    case '--no-control': {
      overrides.controlServer = false;
      return 0;
    }
    case '--reset-ownership': {
      overrides.command = 'reset-ownership';
      return 0;
    }
    case '--version': {
      overrides.command = 'print-version';
      return 0;
    }
    default: {
      throw new Error(`Unknown Prism Host option: ${arg}`);
    }
  }
}

function parseCliOverrides(argv: readonly string[]): ParsedCliOverrides {
  const overrides: ParsedCliOverrides = {
    browseRoots: [],
    command: 'serve',
  };
  for (let index = 0; index < argv.length; index += 1) {
    index += applyCliArg(overrides, argv, index);
  }
  return overrides;
}

function parseEnvBrowseRoots(rawValue: string | undefined): string[] {
  if (!rawValue) {
    return [];
  }
  return rawValue
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

interface ParsedEnvOverrides {
  announce?: boolean;
  browseRoots: string[];
  controlDir?: string;
  controlServer?: boolean;
  dataDir?: string;
  host?: string;
  keepAwake?: KeepAwakeMode;
  makeAllThumbnails?: boolean;
  name?: string;
  port?: number;
  remoteAccess?: boolean;
}

function parseEnvOverrides(env: NodeJS.ProcessEnv): ParsedEnvOverrides {
  return {
    announce: parseOptionalBooleanFlag(env.PRISM_HOST_MDNS),
    browseRoots: parseEnvBrowseRoots(env.PRISM_HOST_BROWSE_ROOTS),
    controlDir: env.PRISM_HOST_CONTROL_DIR?.trim() || undefined,
    controlServer: parseOptionalBooleanFlag(env.PRISM_HOST_CONTROL),
    dataDir: env.PRISM_HOST_DATA_DIR?.trim() || undefined,
    host: env.PRISM_HOST_BIND?.trim() || undefined,
    keepAwake: parseOptionalKeepAwake(env.PRISM_HOST_KEEP_AWAKE),
    makeAllThumbnails: parseOptionalBooleanFlag(env.PRISM_HOST_MAKE_ALL_THUMBNAILS),
    name: env.PRISM_HOST_NAME?.trim() || undefined,
    port: env.PRISM_HOST_PORT ? parsePort(env.PRISM_HOST_PORT) : undefined,
    remoteAccess: parseOptionalBooleanFlag(env.PRISM_HOST_REMOTE_ACCESS),
  };
}

function firstDefined<Value>(values: readonly (Value | undefined)[], fallback: Value): Value {
  for (const value of values) {
    if (value !== undefined) {
      return value;
    }
  }
  return fallback;
}

/**
 * Resolves Prism Host configuration with startup precedence:
 * defaults < `host-settings.json` (in resolved `dataDir`) < environment variables < explicit CLI flags.
 */
export function loadHostConfig(
  argv: readonly string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
): HostCliConfig {
  const cli = parseCliOverrides(argv);
  const envOverrides = parseEnvOverrides(env);
  const dataDir = path.resolve(
    firstDefined([cli.dataDir, envOverrides.dataDir], defaultHostDataDir(env)),
  );
  const controlDir = path.resolve(firstDefined([cli.controlDir, envOverrides.controlDir], dataDir));
  const persisted = readHostSettings(dataDir);
  const browseRoots = [...envOverrides.browseRoots, ...cli.browseRoots];

  return {
    allowedBrowseRoots: browseRoots.length > 0 ? browseRoots : undefined,
    announce: firstDefined([cli.announce, envOverrides.announce, persisted.announce], true),
    command: cli.command,
    controlDir,
    controlServer: firstDefined([cli.controlServer, envOverrides.controlServer], true),
    dataDir,
    host: firstDefined([cli.host, envOverrides.host], DEFAULT_HOST_BIND),
    keepAwake: firstDefined([envOverrides.keepAwake, persisted.keepAwake], DEFAULT_KEEP_AWAKE_MODE),
    makeAllThumbnails: firstDefined(
      [envOverrides.makeAllThumbnails, persisted.makeAllThumbnails],
      false,
    ),
    name: cli.name ?? envOverrides.name ?? persisted.name,
    port: firstDefined([cli.port, envOverrides.port, persisted.port], DEFAULT_HOST_PORT),
    remoteAccess: firstDefined(
      [cli.remoteAccess, envOverrides.remoteAccess, persisted.remoteAccess],
      true,
    ),
    renderAcceleration: parseRenderAcceleration(env.PRISM_GPU),
  };
}
