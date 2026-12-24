import type { HostApiDeps } from '#hosts/host-api';
import { sendPrimaryRecord } from '#hosts/roles/primary-records';
import { getRecordSigner } from '#hosts/roles/record-signer';
import { HOST_MANAGEMENT_PATHS, signFirstPrimaryRecord } from '@prism/sync';

/**
 * Makes `hostId` its library's primary, the one host that writes edits into the library, and
 * remembers its new role, so the library opens editable on this Mac from then on. This Mac signs
 * the library's first primary record, which names the host and starts its operation log. The
 * host refuses unless this Mac is an owner and the library has no primary yet.
 */
export async function makeHostPrimary(deps: HostApiDeps, hostId: string): Promise<void> {
  const host = await deps.store.getSavedHost(hostId);
  if (!host?.libraryId) {
    throw new Error('Choose the library folder on this host first.');
  }
  const record = signFirstPrimaryRecord({
    confirmedAtMs: Date.now(),
    hostKey: host.fingerprint,
    libraryId: host.libraryId,
    signer: await getRecordSigner(deps.store),
  });
  const path = HOST_MANAGEMENT_PATHS.libraryPrimary;
  const hostRole = await sendPrimaryRecord(deps, { hostId, path, record });
  await deps.store.updateHostMetadata(hostId, { hostRole });
}
