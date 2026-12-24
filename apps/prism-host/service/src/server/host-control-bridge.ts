import { ControlEventBroadcaster } from '#control/control-events';
import type { ControlRouteContext } from '#control/control-route-context';
import { HostControlServer } from '#control/control-server';
import { HostControlStatusReader } from '#server/host-control-status';
import type { PrismHostDependencies } from '#server/library-lifecycle';

/**
 * Starts the loopback `HostControlServer`, which the host's own window and command line talk to,
 * and its `ControlEventBroadcaster`, both answering from the live `PrismHost`.
 */
export async function startHostControlServer(
  deps: PrismHostDependencies,
  /** What only someone at the host itself can have it do. */
  callbacks: Pick<ControlRouteContext, 'requestShutdown' | 'resetOwnership' | 'updateSettings'>,
): Promise<{ controlEvents: ControlEventBroadcaster; controlServer: HostControlServer }> {
  const status = new HostControlStatusReader(deps);
  const controlEvents = new ControlEventBroadcaster({
    getStatus: () => status.read(),
    heartbeatIntervalMs: deps.options.controlHeartbeatIntervalMs,
    logBuffer: deps.logBuffer,
    nowMs: deps.nowMs,
  });
  try {
    const controlServer = await HostControlServer.start({
      context: {
        ...deps.routeContext,
        ...callbacks,
        controlEvents,
        getFreshStatus: () => status.readFresh(),
        logBuffer: deps.logBuffer,
      },
      controlDir: deps.options.controlDir ?? deps.options.dataDir,
      startedAtMs: deps.startedAtMs,
    });
    return { controlEvents, controlServer };
  } catch (error) {
    controlEvents.close();
    throw error;
  }
}
