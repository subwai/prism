import type { LoadedHostIdentity } from '#auth/identity';
import { Http2SyncClient } from '@prism/sync';

/** How long each address gets to answer. */
const CONNECT_TIMEOUT_MS = 5000;

/**
 * The first of the primary's addresses that answers from this host with the primary's own key, or
 * `null`. Which one does depends on where this host is: at home the primary's local address,
 * elsewhere its public one.
 */
export async function findAnsweringOrigin(options: {
  /** This host, which connects with its own keys. */
  host: Pick<LoadedHostIdentity, 'certificatePem' | 'privateKeyPem'>;
  /** The primary's public-key fingerprint, `sha256:<hex>`. */
  primaryKey: string;
  /** Where the primary may answer, `https://host:port`, in the order to try. */
  primaryOrigins: readonly string[];
}): Promise<string | null> {
  const { host, primaryKey, primaryOrigins } = options;
  for (const origin of primaryOrigins) {
    try {
      const client = await Http2SyncClient.connect({
        clientIdentity: host,
        connectTimeoutMs: CONNECT_TIMEOUT_MS,
        mode: { expectedHostFingerprint: primaryKey, kind: 'pinned' },
        origin,
      });
      await client.close();
      return origin;
    } catch {
      // Nothing answers there, or another host does.
    }
  }
  return null;
}

/** Says that none of `primaryOrigins` answered. */
export function describeUnreachablePrimary(primaryOrigins: readonly string[]): string {
  return `This host can’t reach the primary. It tried ${primaryOrigins.join(', ')}.`;
}
