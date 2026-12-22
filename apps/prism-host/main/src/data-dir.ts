import { isDevelopmentRun, prismHostFolderName, prismHostLinuxFolderName } from '#app-folder';
import { CONTROL_FILE_NAME } from '@prism/host-service/control';
import { existsSync } from 'node:fs';
import { homedir as osHomedir } from 'node:os';
import path from 'node:path';

const WINDOWS_SERVICE_EXE = 'PrismHostService.exe';

/** Options for resolving the Prism Host data and control directories watched by the desktop app. */
export interface ResolveHostDataDirOptions {
  /** CLI arguments (defaults to `process.argv.slice(2)`). */
  argv?: readonly string[];
  /** Environment variables (defaults to `process.env`). */
  env?: NodeJS.ProcessEnv;
  /** Desktop app executable path used to check for a co-installed Windows service binary. */
  execPath?: string;
  /** File existence probe injected for unit tests. */
  fileExists?: (filePath: string) => boolean;
  /** Current user's home directory injected for unit tests. */
  homedir?: string;
  /** Target platform injected for unit tests. */
  platform?: NodeJS.Platform;
}

/** Resolved Prism Host directories used by the desktop app. */
export interface ResolvedHostDirectories {
  /** Directory containing `control.json` (may be ACL-separated from `dataDir` on Windows). */
  controlDir: string;
  /** Private host data directory holding `host.db` and `host-settings.json`. */
  dataDir: string;
  /** True when the caller explicitly passed `--data-dir` or `PRISM_HOST_DATA_DIR`. */
  isExplicitDataDir: boolean;
}

function parseCliFlagValue(argv: readonly string[], flag: string): string | undefined {
  const prefix = `${flag}=`;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === flag) {
      const value = argv[index + 1]?.trim();
      if (value && !value.startsWith('--')) {
        return value;
      }
      return undefined;
    }
    if (arg?.startsWith(prefix)) {
      const value = arg.slice(prefix.length).trim();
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
    return path.join(homedir, 'Library', 'Application Support', prismHostFolderName(env));
  }
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA ?? path.join(homedir, 'AppData', 'Local');
    return path.join(localAppData, prismHostFolderName(env));
  }
  const xdgDataHome = env.XDG_DATA_HOME ?? path.join(homedir, '.local', 'share');
  return path.join(xdgDataHome, prismHostLinuxFolderName(env));
}

function findWindowsServiceDirectories(options: {
  env: NodeJS.ProcessEnv;
  execPath?: string;
  fileExists: (filePath: string) => boolean;
}): { controlDir: string; dataDir: string } | undefined {
  const { env, execPath, fileExists } = options;
  const programData = env.PROGRAMDATA ?? env.ProgramData ?? String.raw`C:\ProgramData`;
  const programFiles = env.PROGRAMFILES ?? env.ProgramFiles ?? String.raw`C:\Program Files`;
  const serviceRoot = path.join(programData, 'Prism Host');
  const serviceDataDir = path.join(serviceRoot, 'data');
  const serviceControlDir = path.join(serviceRoot, 'control');

  const serviceExeCandidates = [path.join(programFiles, 'Prism Host', WINDOWS_SERVICE_EXE)];
  if (execPath) {
    const execDir = path.dirname(execPath);
    serviceExeCandidates.unshift(
      path.resolve(execDir, '..', WINDOWS_SERVICE_EXE),
      path.resolve(execDir, WINDOWS_SERVICE_EXE),
    );
  }

  const hasSeparatedControl =
    fileExists(path.join(serviceControlDir, CONTROL_FILE_NAME)) ||
    fileExists(serviceControlDir) ||
    serviceExeCandidates.some((candidate) => fileExists(candidate));
  if (hasSeparatedControl) {
    return { controlDir: serviceControlDir, dataDir: serviceDataDir };
  }

  // Fallback for older Windows service installs before `control\` was split out from `data\`.
  for (const legacyDir of [serviceDataDir, serviceRoot]) {
    if (fileExists(path.join(legacyDir, CONTROL_FILE_NAME))) {
      return { controlDir: legacyDir, dataDir: legacyDir };
    }
  }
  return undefined;
}

/**
 * Resolves both `dataDir` and `controlDir` for the desktop app:
 * - Honors explicit `--control-dir` / `PRISM_HOST_CONTROL_DIR` first for `controlDir`.
 * - Honors explicit `--data-dir` / `PRISM_HOST_DATA_DIR` for standalone/dev overrides.
 * - On Windows Service installs, except in a `dev:host` run, uses `%ProgramData%\Prism Host\control` for `control.json` so
 *   the non-elevated desktop app never needs access to `%ProgramData%\Prism Host\data\host.db`.
 * - Defaults `controlDir` to `dataDir` everywhere else (macOS LaunchAgent, standalone/dev mode).
 * - Names the default folder `Prism Host`, or `Prism Host (dev)` in a `dev:host` run.
 */
export function resolveHostDirectories(
  options: ResolveHostDataDirOptions = {},
): ResolvedHostDirectories {
  const argv = options.argv ?? process.argv.slice(2);
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const homedir = options.homedir ?? osHomedir();
  const fileExists = options.fileExists ?? existsSync;
  const execPath = options.execPath ?? process.execPath;

  const explicitDataDir = parseCliFlagValue(argv, '--data-dir') ?? env.PRISM_HOST_DATA_DIR?.trim();
  const explicitControlDir =
    parseCliFlagValue(argv, '--control-dir') ?? env.PRISM_HOST_CONTROL_DIR?.trim();

  if (explicitDataDir) {
    const dataDir = path.resolve(explicitDataDir);
    return {
      controlDir: path.resolve(explicitControlDir ?? dataDir),
      dataDir,
      isExplicitDataDir: true,
    };
  }

  // A dev run keeps to its own folder even where the Windows service is installed.
  if (platform === 'win32' && !isDevelopmentRun(env)) {
    const serviceDirs = findWindowsServiceDirectories({ env, execPath, fileExists });
    if (serviceDirs) {
      return {
        controlDir: path.resolve(explicitControlDir ?? serviceDirs.controlDir),
        dataDir: path.resolve(serviceDirs.dataDir),
        isExplicitDataDir: false,
      };
    }
  }

  const dataDir = path.resolve(defaultHostDataDir(platform, env, homedir));
  return {
    controlDir: path.resolve(explicitControlDir ?? dataDir),
    dataDir,
    isExplicitDataDir: false,
  };
}

/** Resolves the Prism Host `dataDir` matching `@prism/host-service` and installed OS services. */
export function resolveHostDataDir(options: ResolveHostDataDirOptions = {}): string {
  return resolveHostDirectories(options).dataDir;
}
