import type { LoadedHostIdentity } from '#auth/identity';
import { describeUnreachablePrimary, findAnsweringOrigin } from '#mirror/primary/find-primary';
import type { MirrorSource } from '#repositories/mirror-source';
import { errorMessage } from '@prism/shared';
import { type PairedWithHost, pairWithHost } from '@prism/sync';

export interface PairWithPrimaryOptions {
  /** The one-time code from the primary's pairing window. */
  code: string;
  host: LoadedHostIdentity;
  /**
   * The primary's public-key fingerprint, `sha256:<hex>`, or `null` when someone at this host
   * typed in only its address and code. The code then vouches for the key, as it does when any
   * device pairs: pairing fails unless both sides know the code and see the same key.
   */
  primaryKey: string | null;
  /**
   * Where the primary may answer, `https://host:port`, in the order to try. Without its key only
   * the first is tried, as the code must not be used at the wrong host.
   */
  primaryOrigins: readonly string[];
  prismVersion: string;
}

/** Why this host can't follow a primary, to answer the owner with. */
export interface MirrorRefusal {
  kind: 'error';
  message: string;
  status: number;
}

export function refuse(status: number, message: string): MirrorRefusal {
  return { kind: 'error', message, status };
}

/** Pairs this host with a library's primary, as any device pairs, and says which library it is. */
export async function pairWithPrimary(
  options: PairWithPrimaryOptions,
): Promise<{ kind: 'paired'; libraryId: string; source: MirrorSource } | MirrorRefusal> {
  const { host, primaryKey, primaryOrigins } = options;
  // Found before pairing, so that the one-time code is only ever used at the right address.
  const origin =
    primaryKey === null
      ? (primaryOrigins[0] ?? null)
      : await findAnsweringOrigin({ host, primaryKey, primaryOrigins });
  if (origin === null) {
    return refuse(502, describeUnreachablePrimary(primaryOrigins));
  }
  let primary: PairedWithHost;
  try {
    primary = await pairAt(origin, options);
  } catch (error) {
    return refuse(502, `Couldn’t pair with the primary: ${errorMessage(error)}`);
  }
  const { hostRole, libraryId } = primary.host.capabilities;
  if (hostRole !== 'primary' || !libraryId) {
    return refuse(409, 'That host isn’t a library’s primary.');
  }
  return { kind: 'paired', libraryId, source: { hostKey: primary.hostFingerprint, origin } };
}

function pairAt(
  origin: string,
  { code, host, prismVersion }: PairWithPrimaryOptions,
): Promise<PairedWithHost> {
  return pairWithHost({
    code,
    deviceId: host.hostId,
    deviceName: host.name,
    identity: {
      certificatePem: host.certificatePem,
      fingerprint: host.spkiFingerprint,
      privateKeyPem: host.privateKeyPem,
      publicKeyDer: host.publicKeyDer,
    },
    origin,
    prismVersion,
  });
}
