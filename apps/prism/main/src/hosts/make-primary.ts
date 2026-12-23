import { HOST_MANAGEMENT_PATHS, type HostApiDeps } from '#hosts/host-api';
import {
  HOST_API_VERSION,
  HostRoleSchema,
  type PrimaryRecordRequest,
  PRISM_HEADERS,
  signFirstPrimaryRecord,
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
    record: signFirstPrimaryRecord({
      confirmedAtMs: Date.now(),
      hostKey: host.fingerprint,
      libraryId: host.libraryId,
      signer: {
        deviceId: identity.deviceId,
        identity: {
          privateKeyPem: identity.privateKeyPem,
          publicKeyDer: Buffer.from(identity.publicKeyDerBase64, 'base64'),
        },
      },
    }),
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
