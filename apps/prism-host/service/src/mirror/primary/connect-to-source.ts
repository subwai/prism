import type { LoadedHostIdentity } from '#auth/identity';
import type { HostDatabase } from '#database/open';
import { findMirrorSource, type MirrorSource } from '#repositories/mirror-source';
import { Http2SyncClient, type SyncTransportClient } from '@prism/sync';

type ConnectingHost = Pick<LoadedHostIdentity, 'certificatePem' | 'privateKeyPem'>;

/** Connects this host, with its own keys, to the primary it copies. */
export function connectToSource(
  db: HostDatabase,
  host: ConnectingHost,
): Promise<SyncTransportClient> {
  const source = findMirrorSource(db);
  if (!source) {
    throw new Error('This mirror doesn’t know its primary.');
  }
  return connectToPrimary(source, host);
}

/** Connects this host, with its own keys, to `primary`, which has to prove it holds its key. */
export function connectToPrimary(
  primary: MirrorSource,
  host: ConnectingHost,
): Promise<SyncTransportClient> {
  return Http2SyncClient.connect({
    clientIdentity: host,
    mode: { expectedHostFingerprint: primary.hostKey, kind: 'pinned' },
    origin: primary.origin,
  });
}
