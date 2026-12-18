import type { HostControlClient } from '#main/control-client';
import { ManagedHostRunner } from '#main/host-process';
import {
  buildChildExitConnection,
  type ControlStreamHandle,
  type HostSupervisorOptions,
  mergeBoundedLogs,
  pollForControlAttachment,
  type ResolvedSupervisorOptions,
  resolveSupervisorOptions,
} from '#main/supervisor-helpers';
import type { HostConnectionState, HostTrayState } from '#shared/ipc';
import type { ControlFileInfo, HostLogEntry } from '@prism/host/control';
import { OneAfterAnother } from '@prism/shared';

export type { ManagedHostProcess } from '#main/host-process';
export type { ControlStreamHandle, HostSupervisorOptions } from '#main/supervisor-helpers';

/**
 * Supervises the tray app's connection to Prism Host: attaches to an existing service via
 * `control.json`, spawns a managed local host child process when none is running, streams live
 * status/log events, and leaves external services running when the tray app quits.
 */
export class HostSupervisor {
  readonly #options: ResolvedSupervisorOptions;
  readonly #queue = new OneAfterAnother();
  readonly #listeners = new Set<(state: HostTrayState) => void>();
  readonly #runner = new ManagedHostRunner();

  #activeClient: HostControlClient | null = null;
  #clearedThroughLogId = 0;
  #connection: HostConnectionState = {
    kind: 'starting',
    managedByTray: false,
    message: 'Connecting to Prism Host…',
  };
  #eventStream: ControlStreamHandle | null = null;
  #intentionalStop = false;
  #logs: HostLogEntry[] = [];
  #managedByTray = false;
  #startOnLogin: boolean;

  constructor(options: HostSupervisorOptions) {
    this.#options = resolveSupervisorOptions(options);
    this.#startOnLogin = options.initialStartOnLogin ?? false;
  }

  getState(): HostTrayState {
    return {
      connection: this.#connection,
      dataDir: this.#options.dataDir,
      logs: this.#logs,
      managedByTray: this.#managedByTray,
      startOnLogin: this.#startOnLogin,
    };
  }

  subscribe(listener: (state: HostTrayState) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  setStartOnLogin(enabled: boolean): void {
    this.#startOnLogin = enabled;
    this.#emit();
  }

  clearLogsView(): void {
    const latest = this.#logs.at(-1);
    if (latest) {
      this.#clearedThroughLogId = Math.max(this.#clearedThroughLogId, latest.id);
    }
    this.#logs = [];
    this.#emit();
  }

  start = (): Promise<void> => this.#queue.run(() => this.#startInternal());
  stop = (): Promise<void> => this.#queue.run(() => this.#stopInternal());
  restart = (): Promise<void> => this.#queue.run(() => this.#restartInternal());

  disposeForQuit(): Promise<void> {
    return this.#queue.run(async () => {
      this.#intentionalStop = true;
      this.#stopEventStream();
      if (this.#managedByTray && this.#runner.hasChild) {
        await this.#shutdownRunner();
      }
      this.#activeClient = null;
    });
  }

  /** Executes an authenticated control call and optionally refreshes status afterwards. */
  async runControlAction<Result>(
    action: (client: HostControlClient) => Promise<Result>,
    options: { refreshStatus?: boolean } = {},
  ): Promise<Result> {
    if (!this.#activeClient || this.#connection.kind !== 'connected') {
      throw new Error('Prism Host is not connected.');
    }
    const result = await action(this.#activeClient);
    if (options.refreshStatus !== false) {
      const status = await this.#activeClient.getStatus().catch(() => null);
      if (status) {
        this.#setState({ kind: 'connected', managedByTray: this.#managedByTray, status });
      }
    }
    return result;
  }

  async #startInternal(): Promise<void> {
    this.#intentionalStop = false;
    this.#stopEventStream();
    this.#setState({
      kind: 'starting',
      managedByTray: this.#managedByTray,
      message: 'Checking for running Prism Host…',
    });

    const info = this.#options.readControl(this.#options.dataDir);
    const isOwnChild = info !== null && this.#runner.pid === info.pid;
    if (info && (await this.#tryAttachInfo(info, isOwnChild))) {
      return;
    }
    if (!this.#options.autoSpawn) {
      this.#setStopped('Prism Host is not running.');
      return;
    }
    await this.#spawnAndAttach();
  }

  async #stopInternal(): Promise<void> {
    this.#intentionalStop = true;
    this.#stopEventStream();
    if (this.#managedByTray && this.#runner.hasChild) {
      await this.#shutdownRunner();
      this.#activeClient = null;
      this.#managedByTray = false;
      this.#setStopped('Prism Host stopped.');
      return;
    }
    const client = this.#activeClient;
    this.#activeClient = null;
    await client?.requestShutdown().catch(() => null);
    this.#managedByTray = false;
    this.#setStopped(
      client ? 'Requested shutdown of external Prism Host service.' : 'Prism Host is stopped.',
    );
  }

  async #restartInternal(): Promise<void> {
    if (this.#managedByTray && this.#runner.hasChild) {
      await this.#stopInternal();
      this.#intentionalStop = false;
      await this.#spawnAndAttach();
      return;
    }
    this.#intentionalStop = false;
    this.#stopEventStream();
    const previousStartedAt = this.#activeClient?.connection.startedAtMs ?? null;
    const client = this.#activeClient;
    this.#activeClient = null;
    this.#setState({
      kind: 'starting',
      managedByTray: false,
      message: 'Waiting for external Prism Host service to restart…',
    });
    await client?.requestShutdown().catch(() => null);

    const outcome = await pollForControlAttachment({
      accept: (info) => info.startedAtMs !== previousStartedAt,
      attach: (info) => this.#tryAttachInfo(info, false),
      dataDir: this.#options.dataDir,
      pollIntervalMs: this.#options.pollIntervalMs,
      readControl: this.#options.readControl,
      sleep: this.#options.sleep,
      timeoutMs: this.#options.externalRestartTimeoutMs,
    });
    if (outcome !== 'attached') {
      this.#setStopped(
        'External Prism Host service stopped. Start it from your OS service manager or click Start Host.',
      );
    }
  }

  async #tryAttachInfo(info: ControlFileInfo, managedByTray: boolean): Promise<boolean> {
    const client = this.#options.createClient(info, { requestTimeoutMs: 2500 });
    try {
      const status = await client.getStatus();
      const logs = await client.getLogs().catch(() => [] as HostLogEntry[]);
      this.#activeClient = client;
      this.#managedByTray = managedByTray;
      this.#logs = mergeBoundedLogs(this.#logs, logs, this.#clearedThroughLogId) ?? this.#logs;
      this.#setState({ kind: 'connected', managedByTray, status });
      this.#startEventStream();
      return true;
    } catch {
      return false;
    }
  }

  async #spawnAndAttach(): Promise<void> {
    this.#managedByTray = true;
    this.#setState({ kind: 'starting', managedByTray: true, message: 'Starting Prism Host…' });

    const result = await this.#runner.launch({
      attach: (info) => this.#tryAttachInfo(info, true),
      onUnexpectedExit: (exitInfo) => {
        this.#managedByTray = false;
        if (!this.#intentionalStop && this.#connection.kind === 'connected') {
          this.#stopEventStream();
          this.#activeClient = null;
          this.#setState(buildChildExitConnection(exitInfo));
        }
      },
      supervisor: this.#options,
    });

    if (result.kind === 'error') {
      this.#managedByTray = false;
      this.#setState({ kind: 'error', managedByTray: false, message: result.message });
    }
  }

  #startEventStream(): void {
    this.#stopEventStream();
    this.#eventStream = this.#options.createEventStream({
      getConnection: () => this.#options.readControl(this.#options.dataDir),
      onConnected: (connection) => {
        this.#activeClient = this.#options.createClient(connection);
      },
      onDisconnected: () => {
        if (this.#intentionalStop) {
          return;
        }
        const hasHost =
          Boolean(this.#options.readControl(this.#options.dataDir)) || this.#runner.hasChild;
        if (!hasHost) {
          this.#activeClient = null;
          this.#setStopped('Prism Host is not running.');
        } else if (this.#connection.kind === 'connected') {
          this.#setState({
            kind: 'starting',
            managedByTray: this.#managedByTray,
            message: 'Reconnecting to Prism Host…',
          });
        }
      },
      onEvent: (event) => {
        if (event.kind === 'status') {
          this.#setState({
            kind: 'connected',
            managedByTray: this.#managedByTray,
            status: event.status,
          });
        } else if (event.kind === 'log') {
          const merged = mergeBoundedLogs(this.#logs, [event.entry], this.#clearedThroughLogId);
          if (merged) {
            this.#logs = merged;
            this.#emit();
          }
        }
      },
    });
    this.#eventStream.start();
  }

  #shutdownRunner(): Promise<void> {
    return this.#runner.shutdown({
      client: this.#activeClient,
      sleep: this.#options.sleep,
      stopTimeoutMs: this.#options.stopTimeoutMs,
    });
  }

  #stopEventStream(): void {
    this.#eventStream?.stop();
    this.#eventStream = null;
  }

  #setStopped(message: string): void {
    this.#setState({ kind: 'stopped', managedByTray: false, message });
  }

  #setState(next: HostConnectionState): void {
    this.#connection = next;
    this.#emit();
  }

  #emit(): void {
    const snapshot = this.getState();
    for (const listener of this.#listeners) {
      listener(snapshot);
    }
  }
}
