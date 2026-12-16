import { HOST_MANAGEMENT_PATHS, type HostApiDeps } from '#hosts/host-api';
import { HOST_API_VERSION, HostRoleSchema, PRISM_HEADERS } from '@prism/sync';
import { object } from 'valibot';

const API_VERSION_HEADERS = { [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION) };
const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Makes `hostId` its library's primary, the one host that writes edits into the library, and
 * remembers its new role, so the library opens editable on this Mac from then on. The host
 * refuses unless this Mac is an owner and the library has no primary yet.
 */
export async function makeHostPrimary(deps: HostApiDeps, hostId: string): Promise<void> {
  const { body } = await deps.pool.withClient(hostId, (client) =>
    client.requestJson({
      headers: API_VERSION_HEADERS,
      method: 'POST',
      path: HOST_MANAGEMENT_PATHS.libraryPrimary,
      schema: object({ hostRole: HostRoleSchema }),
      timeoutMs: deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    }),
  );
  await deps.store.updateHostMetadata(hostId, { hostRole: body.hostRole });
}
