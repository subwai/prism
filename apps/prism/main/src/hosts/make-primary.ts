import { HOST_MANAGEMENT_PATHS, type HostApiDeps } from '#hosts/host-api';
import type { StoredDeviceIdentity } from '#hosts/store';
import type { SavedHost } from '@prism/shared';
import {
  HOST_API_VERSION,
  HostRoleSchema,
  PRIMARY_RECORD_FORMAT_VERSION,
  type PrimaryRecordRequest,
  PRISM_HEADERS,
  signPrimaryRecord,
} from '@prism/sync';
import { object } from 'valibot';

const API_VERSION_HEADERS = { [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION) };
const DEFAULT_TIMEOUT_MS = 10_000;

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
  const identity = await deps.store.getOrCreateIdentity();
  const request: PrimaryRecordRequest = {
    record: firstPrimaryRecord({ host, identity, libraryId: host.libraryId, nowMs: Date.now() }),
  };
  const { body } = await deps.pool.withClient(hostId, (client) =>
    client.requestJson({
      body: request,
      headers: API_VERSION_HEADERS,
      method: 'POST',
      path: HOST_MANAGEMENT_PATHS.libraryPrimary,
      schema: object({ hostRole: HostRoleSchema }),
      timeoutMs: deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    }),
  );
  await deps.store.updateHostMetadata(hostId, { hostRole: body.hostRole });
}

/** The library's first primary record, naming `host`, signed by this Mac's paired key. */
function firstPrimaryRecord(options: {
  host: SavedHost;
  identity: StoredDeviceIdentity;
  libraryId: string;
  nowMs: number;
}) {
  const { host, identity, libraryId, nowMs } = options;
  return signPrimaryRecord({
    identity: {
      privateKeyPem: identity.privateKeyPem,
      publicKeyDer: Buffer.from(identity.publicKeyDerBase64, 'base64'),
    },
    record: {
      confirmedAtMs: nowMs,
      confirmedByDeviceId: identity.deviceId,
      continuesAfter: null,
      epoch: 1,
      formatVersion: PRIMARY_RECORD_FORMAT_VERSION,
      libraryId,
      previousRecordHash: null,
      primaryHostKey: host.fingerprint,
      primaryNumber: 1,
      reason: 'first-primary',
    },
  });
}
