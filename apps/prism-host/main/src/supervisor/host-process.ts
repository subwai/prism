import type { HostControlClient } from '#control/control-client';
import {
  buildSpawnFailureMessage,
  pollForControlAttachment,
  type ResolvedSupervisorOptions,
} from '#supervisor/supervisor-helpers';
import type { ControlFileInfo } from '@prism/host-service/control';
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const MAX_STDERR_LINES = 24;
const MAX_STDERR_SUMMARY_LENGTH = 280;
const MACOS_INSTALLED_HOST_ROOT = '/Library/Application Support/Prism Host';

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
 * supports packaged installs (`../app/index.js` + `../runtime/node(.exe)` on Windows,
 * `Prism Host.app/Contents/Resources/host/` and legacy `/Library/Application Support/Prism Host`
 * on macOS) alongside dev `out/host-service/index.js`.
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
          // auto-updates replace both the app and the service atomically.
          path.resolve(execDir, '..', 'Resources', 'host', 'app', 'index.js'),
          path.resolve(MACOS_INSTALLED_HOST_ROOT, 'app', 'index.js'),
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
      env: {
        ...process.env,
        ...(useElectronAsNode ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
      },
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

/** Outcome of launching a app-managed host child process and waiting for `control.json`. */
export type ManagedHostLaunchResult = { kind: 'attached' } | { kind: 'error'; message: string };

/** Owns the lifecycle of a app-spawned `@prism/host-service` child process (launch, watch, shutdown). */
export class ManagedHostRunner {
  #child: ManagedHostProcess | null = null;
  #unsubscribeExit: (() => void) | null = null;

  get hasChild(): boolean {
    return this.#child !== null;
  }

  get pid(): number | undefined {
    return this.#child?.pid;
  }

  /** Spawns a managed host child and waits until `attach` succeeds or startup fails/times out. */
  async launch(options: {
    attach: (info: ControlFileInfo) => Promise<boolean>;
    onUnexpectedExit: (info: {
      code: number | null;
      signal: NodeJS.Signals | null;
      stderr: string;
    }) => void;
    supervisor: ResolvedSupervisorOptions;
  }): Promise<ManagedHostLaunchResult> {
    const { supervisor } = options;
    const target = resolveHostLaunchTarget({ explicitEntryPath: supervisor.hostEntryPath });
    if (!target) {
      return {
        kind: 'error',
        message:
          'Could not locate Prism Host bundle (out/host-service/index.js). Build @prism/host-service first.',
      };
    }

    const previousStartedAt = supervisor.readControl(supervisor.controlDir)?.startedAtMs ?? null;
    const child = supervisor.spawnHost({
      controlDir: supervisor.controlDir,
      dataDir: supervisor.dataDir,
      entryPath: target.entryPath,
      nodeExecutable: target.nodeExecutable,
    });
    this.#child = child;
    this.#unsubscribeExit?.();

    let exitedEarly = false;
    this.#unsubscribeExit = child.onExit((code, signal) => {
      exitedEarly = true;
      if (this.#child === child) {
        this.#child = null;
      }
      options.onUnexpectedExit({ code, signal, stderr: child.lastStderr() });
    });

    const outcome = await pollForControlAttachment({
      accept: (info) =>
        info.pid === child.pid ||
        previousStartedAt === null ||
        info.startedAtMs !== previousStartedAt,
      attach: options.attach,
      controlDir: supervisor.controlDir,
      pollIntervalMs: supervisor.pollIntervalMs,
      readControl: supervisor.readControl,
      shouldAbort: () => exitedEarly,
      sleep: supervisor.sleep,
      timeoutMs: supervisor.startTimeoutMs,
    });

    if (outcome === 'attached') {
      return { kind: 'attached' };
    }
    if (outcome === 'timeout') {
      await this.shutdown({
        client: null,
        sleep: supervisor.sleep,
        stopTimeoutMs: supervisor.stopTimeoutMs,
      });
    }
    return { kind: 'error', message: buildSpawnFailureMessage(outcome, child.lastStderr()) };
  }

  /** Gracefully stops the managed child via `POST /control/shutdown`, escalating to SIGTERM/SIGKILL. */
  async shutdown(options: {
    client: HostControlClient | null;
    sleep: (ms: number) => Promise<void>;
    stopTimeoutMs: number;
  }): Promise<void> {
    const child = this.#child;
    this.#unsubscribeExit?.();
    this.#unsubscribeExit = null;
    this.#child = null;
    if (!child) {
      return;
    }

    let exited = child.exitCode !== null;
    let resolveExit: (() => void) | null = null;
    const exitPromise = new Promise<void>((resolve) => {
      if (exited) {
        resolve();
        return;
      }
      resolveExit = resolve;
    });
    const unsubscribe = child.onExit(() => {
      exited = true;
      resolveExit?.();
    });

    try {
      if (!exited && options.client) {
        await options.client.requestShutdown().catch(() => null);
      }
      if (!exited) {
        await Promise.race([exitPromise, options.sleep(options.stopTimeoutMs)]);
      }
      if (!exited) {
        child.kill('SIGTERM');
        await Promise.race([exitPromise, options.sleep(2000)]);
      }
      if (!exited) {
        child.kill('SIGKILL');
      }
    } finally {
      unsubscribe();
    }
  }
}
