import {
  ControlEventStream,
  HostControlClient,
  type HostControlClientOptions,
} from '#control/control-client';
import { type ManagedHostProcess, spawnManagedHostProcess } from '#supervisor/host-process';
import type { HostServiceController } from '#supervisor/service-control';
import { MAX_LOG_ENTRIES } from '@prism/host-ipc';
import {
  type ControlFileInfo,
  type HostControlEvent,
  type HostLogEntry,
  readControlFile,
} from '@prism/host-service/control';

const DEFAULT_START_TIMEOUT_MS = 15_000;
const DEFAULT_STOP_TIMEOUT_MS = 8000;
const DEFAULT_EXTERNAL_RESTART_TIMEOUT_MS = 15_000;
const DEFAULT_POLL_INTERVAL_MS = 150;

/** Injectable control-stream abstraction for unit tests. */
export interface ControlStreamHandle {
  start: () => void;
  stop: () => void;
}

/** Options passed to `spawnHost` when launching a app-owned standalone host process. */
interface SpawnHostProcessOptions {
  controlDir: string;
  dataDir: string;
  entryPath: string;
  nodeExecutable: string | null;
}

/** Options for creating a `HostSupervisor`. */
export interface HostSupervisorOptions {
  autoSpawn?: boolean;
  /** Directory containing `control.json` (defaults to `dataDir`). */
  controlDir?: string;
  createClient?: (
    connection: ControlFileInfo,
    options?: HostControlClientOptions,
  ) => HostControlClient;
  createEventStream?: (options: {
    getConnection: () => ControlFileInfo | null;
    onConnected: (connection: ControlFileInfo) => void;
    onDisconnected: (reason: string) => void;
    onEvent: (event: HostControlEvent) => void;
  }) => ControlStreamHandle;
  dataDir: string;
  externalRestartTimeoutMs?: number;
  extraHostArgs?: readonly string[];
  hostEntryPath?: string;
  initialStartOnLogin?: boolean;
  pollIntervalMs?: number;
  readControl?: (controlDir: string) => ControlFileInfo | null;
  /** OS service controller when Prism Host is installed as a Windows Service or macOS LaunchAgent. */
  serviceController?: HostServiceController | null;
  sleep?: (ms: number) => Promise<void>;
  spawnHost?: (options: SpawnHostProcessOptions) => ManagedHostProcess;
  startTimeoutMs?: number;
  stopTimeoutMs?: number;
}

/** Fully resolved runtime options used internally by `HostSupervisor`. */
export interface ResolvedSupervisorOptions {
  autoSpawn: boolean;
  controlDir: string;
  createClient: NonNullable<HostSupervisorOptions['createClient']>;
  createEventStream: NonNullable<HostSupervisorOptions['createEventStream']>;
  dataDir: string;
  externalRestartTimeoutMs: number;
  hostEntryPath: string | undefined;
  pollIntervalMs: number;
  readControl: (controlDir: string) => ControlFileInfo | null;
  serviceController: HostServiceController | null;
  sleep: (ms: number) => Promise<void>;
  spawnHost: NonNullable<HostSupervisorOptions['spawnHost']>;
  startTimeoutMs: number;
  stopTimeoutMs: number;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref();
  });
}

/** Applies default factories and timeouts to `HostSupervisorOptions`. */
export function resolveSupervisorOptions(
  options: HostSupervisorOptions,
): ResolvedSupervisorOptions {
  const extraHostArgs = options.extraHostArgs ?? [];
  return {
    autoSpawn: options.autoSpawn ?? true,
    controlDir: options.controlDir ?? options.dataDir,
    createClient:
      options.createClient ?? ((connection, opts) => new HostControlClient(connection, opts)),
    createEventStream:
      options.createEventStream ?? ((streamOptions) => new ControlEventStream(streamOptions)),
    dataDir: options.dataDir,
    externalRestartTimeoutMs:
      options.externalRestartTimeoutMs ?? DEFAULT_EXTERNAL_RESTART_TIMEOUT_MS,
    hostEntryPath: options.hostEntryPath,
    pollIntervalMs: options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
    readControl: options.readControl ?? readControlFile,
    serviceController: options.serviceController ?? null,
    sleep: options.sleep ?? defaultSleep,
    spawnHost:
      options.spawnHost ??
      ((spawnOpts) => spawnManagedHostProcess({ ...spawnOpts, extraHostArgs })),
    startTimeoutMs: options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS,
    stopTimeoutMs: options.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS,
  };
}

/** Merges incoming log entries into the bounded log buffer, filtering cleared and duplicate IDs. */
export function mergeBoundedLogs(
  current: readonly HostLogEntry[],
  incoming: readonly HostLogEntry[],
  clearedThroughId: number,
): HostLogEntry[] | null {
  if (incoming.length === 0) {
    return null;
  }
  const existingIds = new Set(current.map((entry) => entry.id));
  let changed = false;
  const next = [...current];
  for (const entry of incoming) {
    if (entry.id <= clearedThroughId || existingIds.has(entry.id)) {
      continue;
    }
    existingIds.add(entry.id);
    next.push(entry);
    changed = true;
  }
  if (!changed) {
    return null;
  }
  next.sort((left, right) => left.id - right.id);
  return next.length > MAX_LOG_ENTRIES ? next.slice(next.length - MAX_LOG_ENTRIES) : next;
}

/** Formats an unexpected child-process exit error including recent stderr lines when present. */
function formatChildExitMessage(options: {
  code: number | null;
  signal: NodeJS.Signals | null;
  stderr: string;
}): string {
  const reason = options.code ?? options.signal ?? 'unknown';
  return options.stderr
    ? `Prism Host exited (${reason}): ${options.stderr}`
    : `Prism Host exited unexpectedly (${reason}).`;
}

/** Polls `readControl` until a matching `control.json` becomes reachable or the deadline expires. */
export async function pollForControlAttachment(options: {
  accept: (info: ControlFileInfo) => boolean;
  attach: (info: ControlFileInfo) => Promise<boolean>;
  controlDir: string;
  pollIntervalMs: number;
  readControl: (controlDir: string) => ControlFileInfo | null;
  shouldAbort?: () => boolean;
  sleep: (ms: number) => Promise<void>;
  timeoutMs: number;
}): Promise<'aborted' | 'attached' | 'timeout'> {
  const deadline = Date.now() + options.timeoutMs;
  while (Date.now() < deadline) {
    if (options.shouldAbort?.()) {
      return 'aborted';
    }
    const info = options.readControl(options.controlDir);
    if (info && options.accept(info) && (await options.attach(info))) {
      return 'attached';
    }
    await options.sleep(options.pollIntervalMs);
  }
  return 'timeout';
}

/** Builds the connection state after a managed child process exits unexpectedly. */
export function buildChildExitConnection(options: {
  code: number | null;
  signal: NodeJS.Signals | null;
  stderr: string;
}): { kind: 'error' | 'stopped'; startedByApp: false; message: string } {
  if (options.code === 0) {
    return { kind: 'stopped', message: 'Prism Host stopped.', startedByApp: false };
  }
  return {
    kind: 'error',
    message: formatChildExitMessage(options),
    startedByApp: false,
  };
}

/** Builds the connection state when spawning a managed host fails before becoming ready. */
export function buildSpawnFailureMessage(outcome: 'aborted' | 'timeout', stderr: string): string {
  if (outcome === 'timeout') {
    return 'Timed out waiting for Prism Host to start.';
  }
  return stderr
    ? `Prism Host failed to start: ${stderr}`
    : 'Prism Host exited before becoming ready.';
}
