import type { HostControlClient } from '#main/control-client';
import {
  probeControlConnection,
  restartExternalHost,
  startInstalledHostService,
  stopExternalHost,
} from '#main/external-host-control';
import { ManagedHostRunner } from '#main/host-process';
import {
  buildChildExitConnection,
  type ControlStreamHandle,
  type HostSupervisorOptions,
  mergeBoundedLogs,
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
 * `control.json`, controls an installed Windows Service / macOS LaunchAgent when present, or
 * spawns a managed local host child process in dev/standalone mode. External services always keep
 * running when the tray app quits.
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
    this.#setStarting('Checking for running Prism Host…', this.#managedByTray);

    const info = this.#options.readControl(this.#options.controlDir);
    if (info && (await this.#tryAttachInfo(info, this.#runner.pid === info.pid))) {
      return;
    }
    if (this.#options.serviceController && !this.#runner.hasChild) {
      this.#managedByTray = false;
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
    if (this.#managedByTray && this.#runner.hasChild) {
      await this.#shutdownRunner();
      this.#activeClient = null;
      this.#managedByTray = false;
      this.#setStopped('Prism Host stopped.');
      return;
    }
    const client = this.#activeClient;
    this.#activeClient = null;
    this.#managedByTray = false;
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
    if (this.#managedByTray && this.#runner.hasChild) {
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
    this.#managedByTray = false;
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

  async #tryAttachInfo(info: ControlFileInfo, managedByTray: boolean): Promise<boolean> {
    const probed = await probeControlConnection(info, this.#options.createClient);
    if (!probed) {
      return false;
    }
    this.#activeClient = probed.client;
    this.#managedByTray = managedByTray;
    this.#logs = mergeBoundedLogs(this.#logs, probed.logs, this.#clearedThroughLogId) ?? this.#logs;
    this.#setState({ kind: 'connected', managedByTray, status: probed.status });
    this.#startEventStream();
    return true;
  }

  async #spawnAndAttach(): Promise<void> {
    this.#managedByTray = true;
    this.#setStarting('Starting Prism Host…', true);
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
          this.#setStarting('Reconnecting to Prism Host…', this.#managedByTray);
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
  #setStarting = (message: string, managedByTray: boolean): void =>
    this.#setState({ kind: 'starting', managedByTray, message });
  #setStopped = (message: string): void =>
    this.#setState({ kind: 'stopped', managedByTray: false, message });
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
