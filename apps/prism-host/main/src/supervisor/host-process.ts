import type { HostControlClient } from '#control/control-client';
import { type ManagedHostProcess, resolveHostLaunchTarget } from '#supervisor/host-launch';
import {
  buildSpawnFailureMessage,
  pollForControlAttachment,
  type ResolvedSupervisorOptions,
} from '#supervisor/supervisor-helpers';
import type { ControlFileInfo } from '@prism/host-service/control';

/** Outcome of launching an app-managed host child process and waiting for `control.json`. */
export type ManagedHostLaunchResult = { kind: 'attached' } | { kind: 'error'; message: string };

/** Owns the lifecycle of an app-spawned `@prism/host-service` child process (launch, watch, shutdown). */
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
