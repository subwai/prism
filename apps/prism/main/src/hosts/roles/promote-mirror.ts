import { fetchHostStatus, type HostApiDeps } from '#hosts/host-api';
import { fetchMirrorStatus } from '#hosts/roles/mirrors';
import {
  fetchNewestRecord,
  requireSavedHost,
  sendPrimaryRecord,
} from '#hosts/roles/primary-records';
import { getRecordSigner } from '#hosts/roles/record-signer';
import { describeStatusFailure } from '#hosts/status-failure';
import type { MirrorAndPrimary } from '@prism/shared';
import { HOST_MANAGEMENT_PATHS, signPromotionRecord } from '@prism/sync';

/**
 * Makes a mirror the library's primary because the old one is gone, whatever the mirror lacks,
 * which the owner has seen and confirmed. Throws, having changed nothing, while the old primary
 * still answers this Mac or the mirror: two hosts would then take edits.
 *
 * The mirror tells the old primary to stop, should it come back.
 */
export async function promoteMirror(deps: HostApiDeps, input: MirrorAndPrimary): Promise<void> {
  const mirror = await requireSavedHost(deps, input.hostId);
  const primary = await requireSavedHost(deps, input.primaryHostId);
  if (await doesAnswer(deps, primary.hostId)) {
    throw new Error(
      `${primary.displayName} still answers this Mac, so it can still take edits. If its library is lost, quit Prism Host on it, and then try again.`,
    );
  }
  const { lastApplied } = await fetchMirrorStatus(deps, mirror.hostId);
  const hostRole = await sendPrimaryRecord(deps, {
    hostId: mirror.hostId,
    path: HOST_MANAGEMENT_PATHS.libraryPrimary,
    record: signPromotionRecord({
      confirmedAtMs: Date.now(),
      continuesAfter: lastApplied,
      hostKey: mirror.fingerprint,
      previous: await fetchNewestRecord(deps, mirror),
      signer: await getRecordSigner(deps.store),
    }),
  });
  await deps.store.updateHostMetadata(primary.hostId, { hostRole: 'read-only' });
  await deps.store.updateHostMetadata(mirror.hostId, { hostRole });
}

/** Whether the host is running, even if it refuses to tell this Mac how it is. */
async function doesAnswer(deps: HostApiDeps, hostId: string): Promise<boolean> {
  try {
    await fetchHostStatus(deps, hostId);
    return true;
  } catch (error) {
    const { kind } = describeStatusFailure(error);
    return kind === 'failed' || kind === 'not-paired';
  }
}
