import { hostOrigins, type LiveHostEndpoint } from '#photos/host-origins';
import type { SavedHost } from '@prism/shared';
import { SyncTransportError } from '@prism/sync';

/** How long to wait for one of a host's addresses to answer before trying the next. */
export const CONNECT_TIMEOUT_MS = 5000;

/**
 * Connects to the first of a host's addresses that answers: where it announces itself on this
 * network now, then its local, custom and public address. `connect` connects to one of them, as an
 * `https://` origin. If none answers, it throws the last failure, unless another computer answered
 * with the wrong key (`pin-mismatch`), which matters more than an address that is just not there.
 */
export async function connectToHost<Client>({
  connect,
  host,
  liveEndpoint = null,
  signal,
}: {
  connect: (origin: string) => Promise<Client>;
  host: Pick<SavedHost, 'addresses' | 'displayName' | 'port'>;
  liveEndpoint?: LiveHostEndpoint | null;
  signal: AbortSignal | undefined;
}): Promise<Client> {
  const origins = hostOrigins(host, liveEndpoint);
  if (origins.length === 0) {
    throw new Error(`No network address saved for host "${host.displayName}".`);
  }
  let wrongKeyError: SyncTransportError | null = null;
  let lastError: unknown = null;
  for (const origin of origins) {
    if (signal?.aborted) {
      throw new SyncTransportError('aborted', 'Connection aborted.');
    }
    try {
      return await connect(origin);
    } catch (error) {
      if (error instanceof SyncTransportError && error.code === 'aborted') {
        throw error;
      }
      if (error instanceof SyncTransportError && error.code === 'pin-mismatch') {
        wrongKeyError = error;
      }
      lastError = error;
    }
  }
  throw wrongKeyError ?? lastError;
}
