import { CONTROL_FILE_NAME } from '@prism/host/control';
import { existsSync } from 'node:fs';
import { homedir as osHomedir } from 'node:os';
import path from 'node:path';

/** Options for resolving the Prism Host data directory watched by the tray app. */
export interface ResolveHostDataDirOptions {
  /** CLI arguments (defaults to `process.argv.slice(2)`). */
  argv?: readonly string[];
  /** Environment variables (defaults to `process.env`). */
  env?: NodeJS.ProcessEnv;
  /** File existence probe injected for unit tests. */
  fileExists?: (filePath: string) => boolean;
  /** Current user's home directory injected for unit tests. */
  homedir?: string;
  /** Target platform injected for unit tests. */
  platform?: NodeJS.Platform;
}

function parseCliDataDir(argv: readonly string[]): string | undefined {
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--data-dir') {
      const value = argv[index + 1]?.trim();
      if (value && !value.startsWith('--')) {
        return value;
      }
      return undefined;
    }
    if (arg?.startsWith('--data-dir=')) {
      const value = arg.slice('--data-dir='.length).trim();
      return value.length > 0 ? value : undefined;
    }
  }
  return undefined;
}

function defaultHostDataDir(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  homedir: string,
): string {
  if (platform === 'darwin') {
    return path.join(homedir, 'Library', 'Application Support', 'Prism Host');
  }
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA ?? path.join(homedir, 'AppData', 'Local');
    return path.join(localAppData, 'Prism Host');
  }
  const xdgDataHome = env.XDG_DATA_HOME ?? path.join(homedir, '.local', 'share');
  return path.join(xdgDataHome, 'prism-host');
}

function findWindowsServiceDataDir(
  env: NodeJS.ProcessEnv,
  fileExists: (filePath: string) => boolean,
): string | undefined {
  const programData = env.PROGRAMDATA ?? env.ProgramData ?? String.raw`C:\ProgramData`;
  const candidates = [
    path.join(programData, 'Prism Host', 'data'),
    path.join(programData, 'Prism Host'),
  ];
  for (const candidate of candidates) {
    if (fileExists(path.join(candidate, CONTROL_FILE_NAME))) {
      return candidate;
    }
  }
  return undefined;
}

/**
 * Resolves the Prism Host `dataDir` containing `control.json`:
 * `--data-dir` flag > `PRISM_HOST_DATA_DIR` > running Windows service `%ProgramData%\Prism Host`
 * > OS default data directory matching `@prism/host`.
 */
export function resolveHostDataDir(options: ResolveHostDataDirOptions = {}): string {
  const argv = options.argv ?? process.argv.slice(2);
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const homedir = options.homedir ?? osHomedir();
  const fileExists = options.fileExists ?? existsSync;

  const cliDir = parseCliDataDir(argv);
  if (cliDir) {
    return path.resolve(cliDir);
  }

  const envDir = env.PRISM_HOST_DATA_DIR?.trim();
  if (envDir) {
    return path.resolve(envDir);
  }

  if (platform === 'win32') {
    const serviceDir = findWindowsServiceDataDir(env, fileExists);
    if (serviceDir) {
      return path.resolve(serviceDir);
    }
  }

  return path.resolve(defaultHostDataDir(platform, env, homedir));
}
