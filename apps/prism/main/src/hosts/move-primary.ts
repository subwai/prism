import { fetchHostStatus, HOST_MANAGEMENT_PATHS, type HostApiDeps } from '#hosts/host-api';
import { fetchMirrorStatus, updateMirrorPrimaryAddress } from '#hosts/mirrors';
import { getRecordSigner } from '#hosts/record-signer';
import type { MirrorAndPrimary, SavedHost } from '@prism/shared';
import {
  HOST_API_VERSION,
  type HostRole,
  HostRoleSchema,
  OPERATION_API_PATHS,
  type PrimaryRecordRequest,
  PrimaryRecordsResponseSchema,
  PRISM_HEADERS,
  type SignedPrimaryRecord,
  signHandoverRecord,
} from '@prism/sync';
import { setTimeout as sleep } from 'node:timers/promises';
import { object } from 'valibot';

// Moving the primary to its mirror. The old primary alone decides, and the mirror then takes over
// by itself, so nothing is left half done if this Mac goes away in between. The hosts' side is in
// `docs/architecture.md`, "Keeping a mirror up to date".

const API_VERSION_HEADERS = { [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION) };
const DEFAULT_TIMEOUT_MS = 10_000;
/** The old primary opens its library again, as a read-only host, before it answers. */
const MOVE_TIMEOUT_MS = 60_000;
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
  const { hostRole } = await sendRecord(deps, primary.hostId, record);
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

async function requireSavedHost(deps: HostApiDeps, hostId: string): Promise<SavedHost> {
  const host = await deps.store.getSavedHost(hostId);
  if (!host) {
    throw new Error('This Mac isn’t paired with that host.');
  }
  return host;
}

/** The record that says `primary` is the library's primary, which the next one follows. */
async function fetchNewestRecord(
  deps: HostApiDeps,
  primary: SavedHost,
): Promise<SignedPrimaryRecord> {
  const { body } = await deps.pool.withClient(primary.hostId, (client) =>
    client.requestJson({
      headers: API_VERSION_HEADERS,
      method: 'GET',
      path: OPERATION_API_PATHS.primaryRecords,
      schema: PrimaryRecordsResponseSchema,
      timeoutMs: deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    }),
  );
  const newest = body.records.at(-1);
  if (!newest) {
    throw new Error(`${primary.displayName} isn’t the library’s primary.`);
  }
  return newest;
}

/** Has the primary stop writing for good, unless the mirror would lack a change. Returns its new role. */
async function sendRecord(
  deps: HostApiDeps,
  primaryHostId: string,
  record: SignedPrimaryRecord,
): Promise<{ hostRole: HostRole }> {
  const { body } = await deps.pool.withClient(primaryHostId, (client) =>
    client.requestJson({
      body: { record } satisfies PrimaryRecordRequest,
      headers: API_VERSION_HEADERS,
      method: 'POST',
      path: HOST_MANAGEMENT_PATHS.libraryPrimaryMove,
      schema: object({ hostRole: HostRoleSchema }),
      timeoutMs: MOVE_TIMEOUT_MS,
    }),
  );
  return body;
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
    // oxlint-disable-next-line no-await-in-loop
    await sleep(TAKE_OVER_LOOK_MS);
  }
  return false;
}
