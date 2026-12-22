import { errorMessage, type HostStatusResult } from '@prism/shared';
import { SyncTransportError } from '@prism/sync';

/** Why a host's status could not be read: every kind of `HostStatusResult` but `online`. */
export type HostStatusFailure = Exclude<HostStatusResult, { kind: 'online' }>;

/**
 * Sorts the error from a failed status read into what it means for the user. An error that
 * isn't the transport's own, such as a refused connection, means nothing answered.
 */
export function describeStatusFailure(error: unknown): HostStatusFailure {
  if (!(error instanceof SyncTransportError)) {
    return { error: errorMessage(error), kind: 'unreachable' };
  }
  switch (error.code) {
    case 'connection-closed':
    case 'timeout': {
      return { error: error.message, kind: 'unreachable' };
    }
    case 'unauthorized': {
      return { kind: 'not-paired' };
    }
    case 'pin-mismatch': {
      return { kind: 'different-host' };
    }
    case 'aborted':
    case 'http-error':
    case 'protocol-error': {
      return { error: error.message, kind: 'failed' };
    }
    // No default
  }
}
