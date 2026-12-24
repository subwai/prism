import { fetchHostStatus, type HostApiDeps } from '#hosts/host-api';
import { fetchMirrorStatus, updateMirrorPrimaryAddress } from '#hosts/roles/mirrors';
import {
  fetchNewestRecord,
  requireSavedHost,
  sendPrimaryRecord,
} from '#hosts/roles/primary-records';
import { getRecordSigner } from '#hosts/roles/record-signer';
import type { MirrorAndPrimary } from '@prism/shared';
import { HOST_MANAGEMENT_PATHS, signHandoverRecord } from '@prism/sync';
import { setTimeout as sleep } from 'node:timers/promises';

// Moving the primary to its mirror. The old primary alone decides, and the mirror then takes over
// by itself, so nothing is left half done if this Mac goes away in between. The hosts' side is in
// `docs/architecture.md`, "Keeping a mirror up to date".

/** The mirror looks for the record at once, and then opens its library again as a primary's. */
const TAKE_OVER_TIMEOUT_MS = 30_000;
const TAKE_OVER_LOOK_MS = 500;

/**
 * Moves the primary to its mirror, and waits for the mirror to take over. Throws, having changed
 * nothing, unless the mirror has every file and this Mac is an owner of both hosts.
 */
export async function movePrimary(
  deps: HostApiDeps,
  input: MirrorAndPrimary,
  takeOverTimeoutMs = TAKE_OVER_TIMEOUT_MS,
): Promise<void> {
  const mirror = await requireSavedHost(deps, input.hostId);
  const primary = await requireSavedHost(deps, input.primaryHostId);
  const { hasCompared, lastApplied, missingFiles, problem } = await fetchMirrorStatus(
    deps,
    mirror.hostId,
  );
  if (!hasCompared || missingFiles > 0 || problem) {
    throw new Error(`${mirror.displayName} doesn’t have the whole library yet.`);
  }
  // Refused unless this Mac is an owner of the mirror too, and the mirror can reach the primary.
  // Without both, the primary would stop but the mirror couldn't take over.
  await updateMirrorPrimaryAddress(deps, input);

  const record = signHandoverRecord({
    confirmedAtMs: Date.now(),
    continuesAfter: lastApplied,
    hostKey: mirror.fingerprint,
    previous: await fetchNewestRecord(deps, primary),
    signer: await getRecordSigner(deps.store),
  });
  const hostRole = await sendPrimaryRecord(deps, {
    hostId: primary.hostId,
    path: HOST_MANAGEMENT_PATHS.libraryPrimaryMove,
    record,
  });
  // Has the mirror look for the record now, rather than at its next check.
  await updateMirrorPrimaryAddress(deps, input).catch(() => null);
  if (!(await hasTakenOver(deps, mirror.hostId, takeOverTimeoutMs))) {
    throw new Error(
      `${primary.displayName} is no longer the primary, but ${mirror.displayName} hasn’t taken over yet. It does so by itself once it can reach ${primary.displayName}, so keep both on.`,
    );
  }
  // Only now: Library Hosts offers the move while the primary is one, and closes its dialog, with
  // whatever it still has to say, once it isn't.
  await deps.store.updateHostMetadata(primary.hostId, { hostRole });
}

/** Waits until the mirror says it is the primary, which this Mac then remembers. */
async function hasTakenOver(
  deps: HostApiDeps,
  hostId: string,
  timeoutMs: number,
): Promise<boolean> {
  const untilMs = Date.now() + timeoutMs;
  while (Date.now() < untilMs) {
    // oxlint-disable-next-line no-await-in-loop -- asks again until it has, one request at a time
    const status = await fetchHostStatus(deps, hostId).catch(() => null);
    if (status?.role === 'primary') {
      return true;
    }
    const remainingMs = untilMs - Date.now();
    if (remainingMs <= 0) {
      return false;
    }
    // oxlint-disable-next-line no-await-in-loop
    await sleep(Math.min(TAKE_OVER_LOOK_MS, remainingMs));
  }
  return false;
}
