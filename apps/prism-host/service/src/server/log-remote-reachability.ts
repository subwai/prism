import type { HostLogBuffer } from '#control/log-buffer';
import type { RemoteReachability } from '#discovery/remote/port-mapper';

/** Records a human-readable structured log entry when remote port-mapping reachability changes. */
export function logRemoteReachabilityChange(
  logBuffer: HostLogBuffer,
  reachability: RemoteReachability,
  publicAddress: string | null,
): void {
  switch (reachability.kind) {
    case 'mapped': {
      const target =
        publicAddress ?? `${reachability.externalAddress}:${reachability.externalPort}`;
      logBuffer.info(
        'remote-access',
        `Mapped external address ${target} via ${reachability.protocol}.`,
      );
      break;
    }
    case 'ipv6-direct': {
      logBuffer.info(
        'remote-access',
        `Direct IPv6 reachability at ${reachability.externalAddress}:${reachability.externalPort}.`,
      );
      break;
    }
    case 'cgnat': {
      logBuffer.warn(
        'remote-access',
        `Remote access blocked by ${reachability.reason} (${reachability.reportedAddress}).`,
      );
      break;
    }
    case 'unavailable': {
      logBuffer.warn('remote-access', `Remote port mapping unavailable: ${reachability.reason}.`);
      break;
    }
    case 'awaiting-owner': {
      logBuffer.info('remote-access', 'Remote access waiting for an owner device to pair.');
      break;
    }
    case 'disabled': {
      logBuffer.info('remote-access', 'Remote access disabled.');
      break;
    }
    // No default
  }
}
