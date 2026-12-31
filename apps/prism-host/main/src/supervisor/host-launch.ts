import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const MAX_STDERR_LINES = 24;
const MAX_STDERR_SUMMARY_LENGTH = 280;

function summarizeStderr(lines: readonly string[]): string {
  const errorLine = lines.findLast((line) => /^(?:[A-Z]\w*Error|Prism Host\b)/u.test(line));
  const summary = errorLine ?? lines.slice(-4).join('\n');
  return summary.length > MAX_STDERR_SUMMARY_LENGTH
    ? `${summary.slice(0, MAX_STDERR_SUMMARY_LENGTH - 1)}…`
    : summary;
}

/** Minimal process handle returned by `spawnHost`, injectable for unit tests. */
export interface ManagedHostProcess {
  readonly exitCode: number | null;
  kill: (signal?: NodeJS.Signals) => boolean;
  readonly lastStderr: () => string;
  onExit: (listener: (code: number | null, signal: NodeJS.Signals | null) => void) => () => void;
  readonly pid: number | undefined;
}

/** Resolved `@prism/host-service` script entry and optional bundled Node binary. */
export interface HostLaunchTarget {
  entryPath: string;
  nodeExecutable: string | null;
}

/** Options for locating the packaged or development `@prism/host-service` entry point and Node runtime. */
export interface ResolveHostLaunchTargetOptions {
  env?: NodeJS.ProcessEnv;
  execPath?: string;
  explicitEntryPath?: string;
  fileExists?: (filePath: string) => boolean;
  moduleDir?: string;
  platform?: NodeJS.Platform;
}

/**
 * Resolves the built `@prism/host-service` entry point and bundled Node binary:
 * supports packaged installs (`../app/index.js` + `../runtime/node.exe` on Windows,
 * `Prism Host.app/Contents/Resources/host/` on macOS) alongside dev `out/host-service/index.js`.
 */
export function resolveHostLaunchTarget(
  options: ResolveHostLaunchTargetOptions = {},
): HostLaunchTarget | null {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const execPath = options.execPath ?? process.execPath;
  const moduleDir = options.moduleDir ?? import.meta.dirname;
  const fileExists = options.fileExists ?? existsSync;
  const execDir = path.dirname(execPath);
  const runtimeBinary = platform === 'win32' ? 'node.exe' : 'node';

  const findBundledNode = (entryPath: string): string | null => {
    const candidates = [
      path.resolve(path.dirname(entryPath), '..', 'runtime', runtimeBinary),
      path.resolve(execDir, '..', 'runtime', runtimeBinary),
    ];
    return candidates.find((candidate) => fileExists(candidate)) ?? null;
  };

  if (options.explicitEntryPath) {
    return {
      entryPath: options.explicitEntryPath,
      nodeExecutable: findBundledNode(options.explicitEntryPath),
    };
  }

  const envPath = env.PRISM_HOST_ENTRY?.trim();
  if (envPath) {
    const resolved = path.resolve(envPath);
    return { entryPath: resolved, nodeExecutable: findBundledNode(resolved) };
  }

  const candidates = [
    // Packaged Windows installer puts the desktop app in `$INSTDIR\desktop` beside `app\` and `runtime\`.
    path.resolve(execDir, '..', 'app', 'index.js'),
    ...(platform === 'darwin'
      ? [
          // Packaged macOS bundle keeps the host service inside `Contents/Resources/host/` so
          // dragging the app installs both and Squirrel.Mac updates them atomically.
          path.resolve(execDir, '..', 'Resources', 'host', 'app', 'index.js'),
        ]
      : []),
    path.resolve(moduleDir, '../../host-service/index.js'),
    path.resolve(moduleDir, '../../../../../out/host-service/index.js'),
  ];
  const entryPath = candidates.find((candidate) => fileExists(candidate));
  if (!entryPath) {
    return null;
  }
  return { entryPath, nodeExecutable: findBundledNode(entryPath) };
}

/**
 * Builds the environment for a managed host child process, prepending the bundled runtime folder
 * to `PATH` so the host finds its bundled `ffmpeg` even when macOS launches the app from Finder.
 */
export function buildManagedHostEnv(options: {
  baseEnv?: NodeJS.ProcessEnv;
  nodeExecutable?: string | null;
  pathDelimiter?: string;
  useElectronAsNode?: boolean;
}): NodeJS.ProcessEnv {
  const baseEnv = options.baseEnv ?? process.env;
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  if (options.nodeExecutable) {
    const runtimeDir = path.dirname(options.nodeExecutable);
    const delimiter = options.pathDelimiter ?? path.delimiter;
    const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH';
    const existingPath = env[pathKey];
    env[pathKey] = existingPath ? `${runtimeDir}${delimiter}${existingPath}` : runtimeDir;
  }
  if (options.useElectronAsNode) {
    env.ELECTRON_RUN_AS_NODE = '1';
  }
  return env;
}

/** Spawns Prism Host as a hidden plain-Node (or `ELECTRON_RUN_AS_NODE=1`) child process. */
export function spawnManagedHostProcess(options: {
  controlDir?: string;
  dataDir: string;
  entryPath: string;
  extraHostArgs: readonly string[];
  nodeExecutable?: string | null;
}): ManagedHostProcess {
  const stderrLines: string[] = [];
  const executable = options.nodeExecutable ?? process.execPath;
  const useElectronAsNode = !options.nodeExecutable && Boolean(process.versions.electron);
  const controlDirArgs =
    options.controlDir && options.controlDir !== options.dataDir
      ? ['--control-dir', options.controlDir]
      : [];

  const child: ChildProcess = spawn(
    executable,
    [options.entryPath, '--data-dir', options.dataDir, ...controlDirArgs, ...options.extraHostArgs],
    {
      env: buildManagedHostEnv({
        nodeExecutable: options.nodeExecutable,
        useElectronAsNode,
      }),
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    },
  );

  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    for (const line of chunk.split(/\r?\n/u)) {
      const trimmed = line.trim();
      if (trimmed.length > 0) {
        stderrLines.push(trimmed);
        if (stderrLines.length > MAX_STDERR_LINES) {
          stderrLines.shift();
        }
      }
    }
  });

  return {
    get exitCode() {
      return child.exitCode;
    },
    kill: (signal) => child.kill(signal),
    lastStderr: () => summarizeStderr(stderrLines),
    onExit: (listener) => {
      child.once('exit', listener);
      return () => {
        child.off('exit', listener);
      };
    },
    get pid() {
      return child.pid;
    },
  };
}
