import type { HostControlClient } from '#control/control-client';
import {
  pollForControlAttachment,
  type ResolvedSupervisorOptions,
} from '#supervisor/supervisor-helpers';
import type { HostConnectionState } from '@prism/host-ipc';
import type { ControlFileInfo, HostControlStatus, HostLogEntry } from '@prism/host-service/control';
import { errorMessage } from '@prism/shared';

/** Connects to a host control server and reads its initial status and buffered logs. */
export async function probeControlConnection(
  info: ControlFileInfo,
  createClient: ResolvedSupervisorOptions['createClient'],
): Promise<{ client: HostControlClient; logs: HostLogEntry[]; status: HostControlStatus } | null> {
  const client = createClient(info, { requestTimeoutMs: 2500 });
  try {
    const status = await client.getStatus();
    const logs = await client.getLogs().catch(() => [] as HostLogEntry[]);
    return { client, logs, status };
  } catch {
    return null;
  }
}

async function runServiceStartAndAttach(options: {
  action: () => Promise<void>;
  attach: (info: ControlFileInfo) => Promise<boolean>;
  failureFallback: string;
  previousStartedAt: number | null;
  supervisor: ResolvedSupervisorOptions;
  timeoutMs: number;
}): Promise<HostConnectionState | null> {
  const { supervisor } = options;
  try {
    await options.action();
  } catch (error) {
    const info = supervisor.readControl(supervisor.controlDir);
    if (info && (await options.attach(info))) {
      return null;
    }
    return { kind: 'error', message: errorMessage(error), startedByApp: false };
  }

  const outcome = await pollForControlAttachment({
    accept: (info) =>
      options.previousStartedAt === null || info.startedAtMs !== options.previousStartedAt,
    attach: options.attach,
    controlDir: supervisor.controlDir,
    pollIntervalMs: supervisor.pollIntervalMs,
    readControl: supervisor.readControl,
    sleep: supervisor.sleep,
    timeoutMs: options.timeoutMs,
  });
  return outcome === 'attached'
    ? null
    : { kind: 'error', message: options.failureFallback, startedByApp: false };
}

/** Starts an installed OS service and waits for its `control.json` to become reachable. */
export function startInstalledHostService(options: {
  attach: (info: ControlFileInfo) => Promise<boolean>;
  onStatus: (message: string) => void;
  previousStartedAt: number | null;
  supervisor: ResolvedSupervisorOptions;
}): Promise<HostConnectionState | null> {
  const { serviceController } = options.supervisor;
  if (!serviceController) {
    return Promise.resolve({
      kind: 'stopped',
      message: 'Prism Host is not running.',
      startedByApp: false,
    });
  }
  options.onStatus('Starting Prism Host service…');
  return runServiceStartAndAttach({
    action: () => serviceController.startService(),
    attach: options.attach,
    failureFallback: 'Timed out waiting for Prism Host service to start.',
    previousStartedAt: options.previousStartedAt,
    supervisor: options.supervisor,
    timeoutMs: options.supervisor.startTimeoutMs,
  });
}

/** Stops an installed OS service (or requests shutdown of an unmanaged external host). */
export async function stopExternalHost(options: {
  attach: (info: ControlFileInfo) => Promise<boolean>;
  client: HostControlClient | null;
  onStatus: (message: string) => void;
  supervisor: ResolvedSupervisorOptions;
}): Promise<HostConnectionState | null> {
  const { serviceController } = options.supervisor;
  if (!serviceController) {
    await options.client?.requestShutdown().catch(() => null);
    return {
      kind: 'stopped',
      message: options.client
        ? 'Requested shutdown of external Prism Host service.'
        : 'Prism Host is stopped.',
      startedByApp: false,
    };
  }
  options.onStatus('Stopping Prism Host service…');
  try {
    await serviceController.stopService();
    return { kind: 'stopped', message: 'Prism Host service stopped.', startedByApp: false };
  } catch (error) {
    const info = options.supervisor.readControl(options.supervisor.controlDir);
    if (info && (await options.attach(info))) {
      return null;
    }
    return { kind: 'error', message: errorMessage(error), startedByApp: false };
  }
}

/** Restarts an installed OS service (or shuts down and awaits an unmanaged external host). */
export async function restartExternalHost(options: {
  attach: (info: ControlFileInfo) => Promise<boolean>;
  client: HostControlClient | null;
  onStatus: (message: string) => void;
  previousStartedAt: number | null;
  supervisor: ResolvedSupervisorOptions;
}): Promise<HostConnectionState | null> {
  const { serviceController } = options.supervisor;
  if (serviceController) {
    options.onStatus('Restarting Prism Host service…');
    return runServiceStartAndAttach({
      action: () => serviceController.restartService(),
      attach: options.attach,
      failureFallback: 'Prism Host service did not come back after restart. Try Start Host again.',
      previousStartedAt: options.previousStartedAt,
      supervisor: options.supervisor,
      timeoutMs: options.supervisor.externalRestartTimeoutMs,
    });
  }
  options.onStatus('Waiting for external Prism Host service to restart…');
  await options.client?.requestShutdown().catch(() => null);
  const outcome = await pollForControlAttachment({
    accept: (info) => info.startedAtMs !== options.previousStartedAt,
    attach: options.attach,
    controlDir: options.supervisor.controlDir,
    pollIntervalMs: options.supervisor.pollIntervalMs,
    readControl: options.supervisor.readControl,
    sleep: options.supervisor.sleep,
    timeoutMs: options.supervisor.externalRestartTimeoutMs,
  });
  return outcome === 'attached'
    ? null
    : {
        kind: 'stopped',
        message:
          'External Prism Host service stopped. Start it from your OS service manager or click Start Host.',
        startedByApp: false,
      };
}
