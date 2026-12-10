import { homedir } from 'node:os';
import path from 'node:path';

/** Default TCP port for Prism Host HTTP/2 + mTLS connections. */
export const DEFAULT_HOST_PORT = 8443;
/** Default network bind address for Prism Host. */
export const DEFAULT_HOST_BIND = '0.0.0.0';

/** Resolved runtime configuration for the Prism Host CLI process. */
export interface HostCliConfig {
  allowedBrowseRoots?: string[];
  announce: boolean;
  dataDir: string;
  host: string;
  name?: string;
  port: number;
  resetOwnership: boolean;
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

/**
 * Parses Prism Host CLI arguments and environment variables into a `HostCliConfig`.
 * CLI flags take precedence over environment variables.
 */
export function loadHostConfig(
  argv: readonly string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
): HostCliConfig {
  let dataDir = env.PRISM_HOST_DATA_DIR?.trim() || defaultHostDataDir(env);
  let host = env.PRISM_HOST_BIND?.trim() || DEFAULT_HOST_BIND;
  let port = env.PRISM_HOST_PORT ? parsePort(env.PRISM_HOST_PORT) : DEFAULT_HOST_PORT;
  let name = env.PRISM_HOST_NAME?.trim() || undefined;
  let announce = parseBooleanFlag(env.PRISM_HOST_MDNS, true);
  let resetOwnership = parseBooleanFlag(env.PRISM_HOST_RESET_OWNERSHIP, false);
  const browseRoots = env.PRISM_HOST_BROWSE_ROOTS
    ? env.PRISM_HOST_BROWSE_ROOTS.split(path.delimiter)
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0)
    : [];

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    switch (arg) {
      case '--data-dir': {
        dataDir = readNextArg(argv, index, '--data-dir');
        index += 1;
        break;
      }
      case '--host': {
        host = readNextArg(argv, index, '--host');
        index += 1;
        break;
      }
      case '--port': {
        port = parsePort(readNextArg(argv, index, '--port'));
        index += 1;
        break;
      }
      case '--name': {
        name = readNextArg(argv, index, '--name');
        index += 1;
        break;
      }
      case '--browse-root': {
        browseRoots.push(readNextArg(argv, index, '--browse-root'));
        index += 1;
        break;
      }
      case '--no-mdns': {
        announce = false;
        break;
      }
      case '--reset-ownership': {
        resetOwnership = true;
        break;
      }
      default: {
        throw new Error(`Unknown Prism Host option: ${arg}`);
      }
    }
  }

  return {
    allowedBrowseRoots: browseRoots.length > 0 ? browseRoots : undefined,
    announce,
    dataDir: path.resolve(dataDir),
    host,
    name,
    port,
    resetOwnership,
  };
}
