import { candidateOriginsOf } from '#hosts/connection-pool';
import {
  closeHostPairingWindow,
  fetchHostStatus,
  HOST_MANAGEMENT_PATHS,
  type HostApiDeps,
  openHostPairingWindow,
} from '#hosts/host-api';
import type {
  ApproveMassChangeInput,
  MakeMirrorInput,
  MirrorAndPrimary,
  SavedHost,
} from '@prism/shared';
import { checkWindowsSegment, HOST_API_VERSION, HostRoleSchema, PRISM_HEADERS } from '@prism/sync';
import {
  array,
  boolean,
  type InferOutput,
  minValue,
  nullable,
  number,
  object,
  pipe,
  safeInteger,
  string,
} from 'valibot';

// An owner's side of a mirror host: making a host one, and seeing how its copy is doing.

const API_VERSION_HEADERS = { [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION) };
const DEFAULT_TIMEOUT_MS = 10_000;
/** The mirror tries each of the primary's addresses, and may then have to pair and open the copy. */
const REACH_PRIMARY_TIMEOUT_MS = 60_000;
const FALLBACK_FOLDER_NAME = 'Photos';

const NonNegativeInt = pipe(number(), safeInteger(), minValue(0));
const MirrorProblemSchema = object({
  approvableThroughSequence: nullable(NonNegativeInt),
  isPrimaryUnreachable: boolean(),
  message: string(),
});
const LogEntrySchema = object({ hash: string(), sequence: NonNegativeInt });
/** How a mirror is doing, as its host says; the window shows all but `lastApplied`. */
const MirrorStatusSchema = object({
  caughtUpAtMs: nullable(NonNegativeInt),
  firstMissingFiles: array(string()),
  hasCompared: boolean(),
  /** The last entry of the primary's log the mirror applied. */
  lastApplied: nullable(LogEntrySchema),
  missingFiles: NonNegativeInt,
  primaryKey: nullable(string()),
  problem: nullable(MirrorProblemSchema),
});

/** Makes a host a mirror of the primary's library, with its copy in a new folder. */
export async function makeHostMirror(deps: HostApiDeps, input: MakeMirrorInput): Promise<void> {
  const primary = await findPrimary(deps, input.primaryHostId);
  await askToCopyPrimary(deps, {
    body: { folderName: mirrorFolderName(primary.libraryName), location: input.location },
    hostId: input.hostId,
    path: HOST_MANAGEMENT_PATHS.libraryMirror,
    primary,
  });
}

/**
 * Has a mirror follow the host that is its library's primary now. The old primary can follow it
 * too, and becomes a mirror in the folder it has.
 */
export async function followPrimary(deps: HostApiDeps, input: MirrorAndPrimary): Promise<void> {
  await askToCopyPrimary(deps, {
    hostId: input.hostId,
    path: HOST_MANAGEMENT_PATHS.libraryMirrorPrimary,
    primary: await findPrimary(deps, input.primaryHostId),
  });
}

/**
 * Asks a host, over `path`, to pair with the primary and copy its library. This opens a pairing
 * window on the primary and passes its code on: the owner never sees one.
 */
async function askToCopyPrimary(
  deps: HostApiDeps,
  request: { body?: object; hostId: string; path: string; primary: SavedHost },
): Promise<void> {
  const { hostId, primary } = request;
  const { code } = await openHostPairingWindow(deps, { hostId: primary.hostId, role: 'viewer' });
  try {
    const { body } = await deps.pool.withClient(hostId, (client) =>
      client.requestJson({
        body: {
          ...request.body,
          code,
          primaryKey: primary.fingerprint,
          primaryOrigins: candidateOriginsOf(primary),
        },
        headers: API_VERSION_HEADERS,
        method: 'POST',
        path: request.path,
        schema: object({ hostRole: HostRoleSchema }),
        timeoutMs: REACH_PRIMARY_TIMEOUT_MS,
      }),
    );
    await deps.store.updateHostMetadata(hostId, {
      hostRole: body.hostRole,
      libraryId: primary.libraryId,
      libraryName: primary.libraryName,
    });
  } catch (error) {
    // The code wasn't used, or no longer matters.
    await closeHostPairingWindow(deps, primary.hostId).catch(() => null);
    throw error;
  }
}

/**
 * The primary as this computer knows it, after asking it for its public address, which a home's
 * internet provider changes now and then. If it doesn't answer, what is saved has to do.
 */
async function findPrimary(deps: HostApiDeps, hostId: string): Promise<SavedHost> {
  await fetchHostStatus(deps, hostId).catch(() => null);
  const primary = await deps.store.getSavedHost(hostId);
  if (!primary) {
    throw new Error('This computer isn’t paired with the library’s primary.');
  }
  return primary;
}

/** Tells a mirror every address this computer knows its primary by, for it to try. */
export async function updateMirrorPrimaryAddress(
  deps: HostApiDeps,
  input: MirrorAndPrimary,
): Promise<void> {
  const primary = await findPrimary(deps, input.primaryHostId);
  await deps.pool.withClient(input.hostId, (client) =>
    client.requestJson({
      body: { primaryOrigins: candidateOriginsOf(primary) },
      headers: API_VERSION_HEADERS,
      method: 'PUT',
      path: HOST_MANAGEMENT_PATHS.libraryMirrorPrimaryAddress,
      timeoutMs: REACH_PRIMARY_TIMEOUT_MS,
    }),
  );
}

/** The library's name, unless that can't be a folder's name on Windows, as a whole drive's can't. */
function mirrorFolderName(libraryName: string | null): string {
  return libraryName && checkWindowsSegment(libraryName).length === 0
    ? libraryName
    : FALLBACK_FOLDER_NAME;
}

/** How `hostId`, a mirror, is doing. */
export async function fetchMirrorStatus(
  deps: HostApiDeps,
  hostId: string,
): Promise<InferOutput<typeof MirrorStatusSchema>> {
  const { body } = await deps.pool.withClient(hostId, (client) =>
    client.requestJson({
      headers: API_VERSION_HEADERS,
      method: 'GET',
      path: HOST_MANAGEMENT_PATHS.libraryMirror,
      schema: MirrorStatusSchema,
      timeoutMs: deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    }),
  );
  return body;
}

/** Lets a mirror apply the mass change it stopped at. */
export async function approveMassChange(
  deps: HostApiDeps,
  input: ApproveMassChangeInput,
): Promise<void> {
  await deps.pool.withClient(input.hostId, (client) =>
    client.requestJson({
      body: { throughSequence: input.throughSequence },
      headers: API_VERSION_HEADERS,
      method: 'POST',
      path: HOST_MANAGEMENT_PATHS.libraryMirrorApproval,
      timeoutMs: deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    }),
  );
}
