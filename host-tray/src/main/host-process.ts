import type { HostControlClient } from '#main/control-client';
import {
  buildSpawnFailureMessage,
  pollForControlAttachment,
  type ResolvedSupervisorOptions,
} from '#main/supervisor-helpers';
import type { ControlFileInfo } from '@prism/host/control';
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const MAX_STDERR_LINES = 8;

/** Minimal process handle returned by `spawnHost`, injectable for unit tests. */
export interface ManagedHostProcess {
  readonly exitCode: number | null;
  kill: (signal?: NodeJS.Signals) => boolean;
  readonly lastStderr: () => string;
  onExit: (listener: (code: number | null, signal: NodeJS.Signals | null) => void) => () => void;
  readonly pid: number | undefined;
}

/** Finds the built plain-Node `out/host/index.js` entry point for managed child launches. */
function resolveHostEntryPath(explicitPath?: string): string | null {
  if (explicitPath) {
    return explicitPath;
  }
  const envPath = process.env.PRISM_HOST_ENTRY?.trim();
  if (envPath) {
    return path.resolve(envPath);
  }
  const candidates = [
    path.resolve(import.meta.dirname, '../../host/index.js'),
    path.resolve(import.meta.dirname, '../../../out/host/index.js'),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

/** Spawns Prism Host as a hidden plain-Node (or `ELECTRON_RUN_AS_NODE=1`) child process. */
export function spawnManagedHostProcess(options: {
  dataDir: string;
  entryPath: string;
  extraHostArgs: readonly string[];
}): ManagedHostProcess {
  const stderrLines: string[] = [];
  const child: ChildProcess = spawn(
    process.execPath,
    [options.entryPath, '--data-dir', options.dataDir, ...options.extraHostArgs],
    {
      env: {
        ...process.env,
        ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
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
    lastStderr: () => stderrLines.join('\n'),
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

/** Outcome of launching a tray-managed host child process and waiting for `control.json`. */
export type ManagedHostLaunchResult = { kind: 'attached' } | { kind: 'error'; message: string };

/** Owns the lifecycle of a tray-spawned `@prism/host` child process (launch, watch, shutdown). */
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
    const entryPath = resolveHostEntryPath(supervisor.hostEntryPath);
    if (!entryPath) {
      return {
        kind: 'error',
        message: 'Could not locate Prism Host bundle (out/host/index.js). Build @prism/host first.',
      };
    }

    const previousStartedAt = supervisor.readControl(supervisor.dataDir)?.startedAtMs ?? null;
    const child = supervisor.spawnHost({ dataDir: supervisor.dataDir, entryPath });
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
      dataDir: supervisor.dataDir,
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
