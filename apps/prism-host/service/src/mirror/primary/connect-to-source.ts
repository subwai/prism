import type { LoadedHostIdentity } from '#auth/identity';
import type { HostDatabase } from '#database/open';
import { findMirrorSource } from '#repositories/mirror-source';
import { Http2SyncClient, type SyncTransportClient } from '@prism/sync';

/** Connects this host, with its own keys, to the primary it copies, or copied until it took over. */
export function connectToSource(
  db: HostDatabase,
  host: Pick<LoadedHostIdentity, 'certificatePem' | 'privateKeyPem'>,
): Promise<SyncTransportClient> {
  const source = findMirrorSource(db);
  if (!source) {
    throw new Error('This mirror doesn’t know its primary.');
  }
  return Http2SyncClient.connect({
    clientIdentity: host,
    mode: { expectedHostFingerprint: source.hostKey, kind: 'pinned' },
    origin: source.origin,
  });
}
