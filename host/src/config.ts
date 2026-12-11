import { homedir } from 'node:os';
import path from 'node:path';

/** Default TCP port for Prism Host HTTP/2 + mTLS connections. */
export const DEFAULT_HOST_PORT = 8443;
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
  dataDir: string;
  host: string;
  name?: string;
  port: number;
  remoteAccess: boolean;
}

interface MutableHostConfig {
  announce: boolean;
  browseRoots: string[];
  command: HostCommand;
  dataDir: string;
  host: string;
  name?: string;
  port: number;
  remoteAccess: boolean;
}

/** Returns the default SSD data directory for Prism Host on the current operating system. */
function defaultHostDataDir(env: NodeJS.ProcessEnv = process.env): string {
  if (process.platform === 'darwin') {
    return path.join(homedir(), 'Library', 'Application Support', 'Prism Host');
  }
  if (process.platform === 'win32') {
    const localAppData = env.LOCALAPPDATA ?? path.join(homedir(), 'AppData', 'Local');
    return path.join(localAppData, 'Prism Host');
  }
  const xdgDataHome = env.XDG_DATA_HOME ?? path.join(homedir(), '.local', 'share');
  return path.join(xdgDataHome, 'prism-host');
}

function parsePort(rawValue: string): number {
  const parsed = Number(rawValue);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65_535) {
    throw new Error(`Invalid port "${rawValue}": expected an integer between 0 and 65535.`);
  }
  return parsed;
}

function parseBooleanFlag(rawValue: string | undefined, defaultValue: boolean): boolean {
  if (rawValue === undefined) {
    return defaultValue;
  }
  const normalized = rawValue.trim().toLowerCase();
  if (normalized === '0' || normalized === 'false' || normalized === 'no' || normalized === 'off') {
    return false;
  }
  if (normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on') {
    return true;
  }
  return defaultValue;
}

function readNextArg(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`Missing value for ${flag}.`);
  }
  return value;
}

function applyCliArg(config: MutableHostConfig, argv: readonly string[], index: number): number {
  const arg = argv[index];
  switch (arg) {
    case '--data-dir': {
      config.dataDir = readNextArg(argv, index, '--data-dir');
      return 1;
    }
    case '--host': {
      config.host = readNextArg(argv, index, '--host');
      return 1;
    }
    case '--port': {
      config.port = parsePort(readNextArg(argv, index, '--port'));
      return 1;
    }
    case '--name': {
      config.name = readNextArg(argv, index, '--name');
      return 1;
    }
    case '--browse-root': {
      config.browseRoots.push(readNextArg(argv, index, '--browse-root'));
      return 1;
    }
    case '--no-mdns': {
      config.announce = false;
      return 0;
    }
    case '--no-remote-access': {
      config.remoteAccess = false;
      return 0;
    }
    case '--reset-ownership': {
      config.command = 'reset-ownership';
      return 0;
    }
    case '--version': {
      config.command = 'print-version';
      return 0;
    }
    default: {
      throw new Error(`Unknown Prism Host option: ${arg}`);
    }
  }
}

/**
 * Parses Prism Host CLI arguments and environment variables into a `HostCliConfig`.
 * CLI flags take precedence over environment variables.
 */
export function loadHostConfig(
  argv: readonly string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
): HostCliConfig {
  const config: MutableHostConfig = {
    announce: parseBooleanFlag(env.PRISM_HOST_MDNS, true),
    browseRoots: env.PRISM_HOST_BROWSE_ROOTS
      ? env.PRISM_HOST_BROWSE_ROOTS.split(path.delimiter)
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0)
      : [],
    command: 'serve',
    dataDir: env.PRISM_HOST_DATA_DIR?.trim() || defaultHostDataDir(env),
    host: env.PRISM_HOST_BIND?.trim() || DEFAULT_HOST_BIND,
    name: env.PRISM_HOST_NAME?.trim() || undefined,
    port: env.PRISM_HOST_PORT ? parsePort(env.PRISM_HOST_PORT) : DEFAULT_HOST_PORT,
    remoteAccess: parseBooleanFlag(env.PRISM_HOST_REMOTE_ACCESS, true),
  };

  for (let index = 0; index < argv.length; index += 1) {
    index += applyCliArg(config, argv, index);
  }

  return {
    allowedBrowseRoots: config.browseRoots.length > 0 ? config.browseRoots : undefined,
    announce: config.announce,
    command: config.command,
    dataDir: path.resolve(config.dataDir),
    host: config.host,
    name: config.name,
    port: config.port,
    remoteAccess: config.remoteAccess,
  };
}
