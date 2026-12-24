import type { LoadedHostIdentity } from '#auth/identity';
import type { HostLogBuffer } from '#control/log-buffer';
import type { HostDatabase } from '#database/open';
import type { MirrorPuller } from '#mirror/mirror-puller';
import { describeUnreachablePrimary, findAnsweringOrigin } from '#mirror/primary/find-primary';
import { findMirrorSource, saveMirrorSource } from '#repositories/mirror-source';

export type ChangePrimaryAddressResult =
  | { kind: 'ok' }
  | { kind: 'error'; message: string; status: number };

/**
 * Has this mirror follow its primary at the first of `primaryOrigins` that answers. It keeps to
 * the primary it already trusts, by its key, so this can't point it at another host.
 */
export async function changePrimaryAddress(options: {
  db: HostDatabase;
  host: LoadedHostIdentity;
  logBuffer?: HostLogBuffer;
  /** Where the primary may answer, `https://host:port`, in the order to try. */
  primaryOrigins: readonly string[];
  /** What follows the primary, or `null` if this host isn't a mirror. */
  puller: MirrorPuller | null;
}): Promise<ChangePrimaryAddressResult> {
  const { db, host, logBuffer, primaryOrigins, puller } = options;
  const primary = findMirrorSource(db);
  if (!puller || !primary) {
    return { kind: 'error', message: 'This host isn’t a mirror.', status: 409 };
  }
  const origin = await findAnsweringOrigin({ host, primaryKey: primary.hostKey, primaryOrigins });
  if (origin === null) {
    return { kind: 'error', message: describeUnreachablePrimary(primaryOrigins), status: 502 };
  }
  saveMirrorSource(db, { ...primary, origin });
  logBuffer?.info('library', `This mirror now follows its primary at ${origin}.`);
  puller.checkAgain();
  return { kind: 'ok' };
}
