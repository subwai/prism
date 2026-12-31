import type { HostControlClient } from '#control/control-client';
import {
  probeControlConnection,
  restartExternalHost,
  startInstalledHostService,
  stopExternalHost,
} from '#supervisor/external-host-control';
import { ManagedHostRunner } from '#supervisor/host-process';
import {
  buildChildExitConnection,
  type ControlStreamHandle,
  type HostSupervisorOptions,
  mergeBoundedLogs,
  type ResolvedSupervisorOptions,
  resolveSupervisorOptions,
} from '#supervisor/supervisor-helpers';
import type { HostAppState, HostConnectionState } from '@prism/host-ipc';
import type { ControlFileInfo, HostLogEntry } from '@prism/host-service/control';
import { OneAfterAnother } from '@prism/shared';

export type { ManagedHostProcess } from '#supervisor/host-launch';
export type { ControlStreamHandle, HostSupervisorOptions } from '#supervisor/supervisor-helpers';

/**
 * Supervises the desktop app's connection to Prism Host: attaches to an existing service via
 * `control.json`, controls an installed Windows Service when present, or spawns a managed local
 * host child process on macOS and in dev/standalone mode. External services keep running when the
 * desktop app quits; a managed child stops on quit.
 */
export class HostSupervisor {
  readonly #options: ResolvedSupervisorOptions;
  readonly #queue = new OneAfterAnother();
  readonly #listeners = new Set<(state: HostAppState) => void>();
  readonly #runner = new ManagedHostRunner();

  #activeClient: HostControlClient | null = null;
  #clearedThroughLogId = 0;
  #connection: HostConnectionState = {
    kind: 'starting',
    message: 'Connecting to Prism Host…',
    startedByApp: false,
  };
  #eventStream: ControlStreamHandle | null = null;
  #intentionalStop = false;
  #logs: HostLogEntry[] = [];
  #startedByApp = false;
  #startOnLogin: boolean;

  constructor(options: HostSupervisorOptions) {
    this.#options = resolveSupervisorOptions(options);
    this.#startOnLogin = options.initialStartOnLogin ?? false;
  }

  getState(): HostAppState {
    return {
      connection: this.#connection,
      dataDir: this.#options.dataDir,
      logs: this.#logs,
      startOnLogin: this.#startOnLogin,
      startedByApp: this.#startedByApp,
    };
  }

  subscribe(listener: (state: HostAppState) => void): () => void {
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
      if (this.#startedByApp && this.#runner.hasChild) {
        await this.#shutdownRunner();
      }
      this.#activeClient = null;
    });
  }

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
        this.#setState({ kind: 'connected', startedByApp: this.#startedByApp, status });
      }
    }
    return result;
  }

  async #startInternal(): Promise<void> {
    this.#intentionalStop = false;
    this.#stopEventStream();
    this.#setStarting('Checking for running Prism Host…', this.#startedByApp);

    const info = this.#options.readControl(this.#options.controlDir);
    if (info && (await this.#tryAttachInfo(info, this.#runner.pid === info.pid))) {
      return;
    }
    if (this.#options.serviceController && !this.#runner.hasChild) {
      this.#startedByApp = false;
      this.#setState(
        await startInstalledHostService({
          attach: this.#attachExternal,
          onStatus: this.#reportExternalStatus,
          previousStartedAt: info?.startedAtMs ?? null,
          supervisor: this.#options,
        }),
      );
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
    if (this.#startedByApp && this.#runner.hasChild) {
      await this.#shutdownRunner();
      this.#activeClient = null;
      this.#startedByApp = false;
      this.#setStopped('Prism Host stopped.');
      return;
    }
    const client = this.#activeClient;
    this.#activeClient = null;
    this.#startedByApp = false;
    this.#setState(
      await stopExternalHost({
        attach: this.#attachExternal,
        client,
        onStatus: this.#reportExternalStatus,
        supervisor: this.#options,
      }),
    );
  }

  async #restartInternal(): Promise<void> {
    if (this.#startedByApp && this.#runner.hasChild) {
      await this.#stopInternal();
      this.#intentionalStop = false;
      await this.#spawnAndAttach();
      return;
    }
    this.#intentionalStop = false;
    this.#stopEventStream();
    const previousStartedAt =
      this.#activeClient?.connection.startedAtMs ??
      this.#options.readControl(this.#options.controlDir)?.startedAtMs ??
      null;
    const client = this.#activeClient;
    this.#activeClient = null;
    this.#startedByApp = false;
    this.#setState(
      await restartExternalHost({
        attach: this.#attachExternal,
        client,
        onStatus: this.#reportExternalStatus,
        previousStartedAt,
        supervisor: this.#options,
      }),
    );
  }

  #attachExternal = (info: ControlFileInfo): Promise<boolean> => this.#tryAttachInfo(info, false);
  #reportExternalStatus = (message: string): void => this.#setStarting(message, false);

  async #tryAttachInfo(info: ControlFileInfo, startedByApp: boolean): Promise<boolean> {
    const probed = await probeControlConnection(info, this.#options.createClient);
    if (!probed) {
      return false;
    }
    this.#activeClient = probed.client;
    this.#startedByApp = startedByApp;
    this.#logs = mergeBoundedLogs(this.#logs, probed.logs, this.#clearedThroughLogId) ?? this.#logs;
    this.#setState({ kind: 'connected', startedByApp, status: probed.status });
    this.#startEventStream();
    return true;
  }

  async #spawnAndAttach(): Promise<void> {
    this.#startedByApp = true;
    this.#setStarting('Starting Prism Host…', true);
    const result = await this.#runner.launch({
      attach: (info) => this.#tryAttachInfo(info, true),
      onUnexpectedExit: (exitInfo) => {
        this.#startedByApp = false;
        if (!this.#intentionalStop && this.#connection.kind === 'connected') {
          this.#stopEventStream();
          this.#activeClient = null;
          this.#setState(buildChildExitConnection(exitInfo));
        }
      },
      supervisor: this.#options,
    });
    if (result.kind === 'error') {
      this.#startedByApp = false;
      this.#setState({ kind: 'error', message: result.message, startedByApp: false });
    }
  }

  #startEventStream(): void {
    this.#stopEventStream();
    this.#eventStream = this.#options.createEventStream({
      getConnection: () => this.#options.readControl(this.#options.controlDir),
      onConnected: (connection) => {
        this.#activeClient = this.#options.createClient(connection);
      },
      onDisconnected: () => {
        if (this.#intentionalStop) {
          return;
        }
        const hasHost =
          Boolean(this.#options.readControl(this.#options.controlDir)) || this.#runner.hasChild;
        if (!hasHost) {
          this.#activeClient = null;
          this.#setStopped('Prism Host is not running.');
        } else if (this.#connection.kind === 'connected') {
          this.#setStarting('Reconnecting to Prism Host…', this.#startedByApp);
        }
      },
      onEvent: (event) => {
        if (event.kind === 'status') {
          this.#setState({
            kind: 'connected',
            startedByApp: this.#startedByApp,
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
  #setStarting = (message: string, startedByApp: boolean): void =>
    this.#setState({ kind: 'starting', message, startedByApp });
  #setStopped = (message: string): void =>
    this.#setState({ kind: 'stopped', message, startedByApp: false });
  #setState(next: HostConnectionState | null): void {
    if (!next) {
      return;
    }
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
