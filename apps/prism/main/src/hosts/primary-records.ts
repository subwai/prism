import type { HOST_MANAGEMENT_PATHS, HostApiDeps } from '#hosts/host-api';
import type { SavedHost } from '@prism/shared';
import {
  HOST_API_VERSION,
  type HostRole,
  HostRoleSchema,
  OPERATION_API_PATHS,
  type PrimaryRecordRequest,
  PrimaryRecordsResponseSchema,
  PRISM_HEADERS,
  type SignedPrimaryRecord,
} from '@prism/sync';
import { object } from 'valibot';

// What making, moving and replacing a library's primary share: each signs the library's next
// primary record on this Mac, and sends it to the host it concerns.

const API_VERSION_HEADERS = { [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION) };
const DEFAULT_TIMEOUT_MS = 10_000;
/** The host opens its library again for its new role before it answers. */
const NEW_ROLE_TIMEOUT_MS = 60_000;

export async function requireSavedHost(deps: HostApiDeps, hostId: string): Promise<SavedHost> {
  const host = await deps.store.getSavedHost(hostId);
  if (!host) {
    throw new Error('This Mac isn’t paired with that host.');
  }
  return host;
}

/** The newest record `host` has of which host is its library's primary, which the next follows. */
export async function fetchNewestRecord(
  deps: HostApiDeps,
  host: SavedHost,
): Promise<SignedPrimaryRecord> {
  const { body } = await deps.pool.withClient(host.hostId, (client) =>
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
    throw new Error(`${host.displayName} doesn’t know which host is the primary.`);
  }
  return newest;
}

/**
 * Sends a host a record: over `libraryPrimary` to make it the primary, or over `libraryPrimaryMove`
 * to have it stop. Returns the host's new role.
 */
export async function sendPrimaryRecord(
  deps: HostApiDeps,
  request: {
    hostId: string;
    path: (typeof HOST_MANAGEMENT_PATHS)['libraryPrimary' | 'libraryPrimaryMove'];
    record: SignedPrimaryRecord;
  },
): Promise<HostRole> {
  const { hostId, path, record } = request;
  const { body } = await deps.pool.withClient(hostId, (client) =>
    client.requestJson({
      body: { record } satisfies PrimaryRecordRequest,
      headers: API_VERSION_HEADERS,
      method: 'POST',
      path,
      schema: object({ hostRole: HostRoleSchema }),
      timeoutMs: NEW_ROLE_TIMEOUT_MS,
    }),
  );
  return body.hostRole;
}
