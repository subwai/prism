import type { HostAppAPI } from '@prism/host-ipc';
import { mainProcessErrorMessage } from '@prism/shared';
import { QueryClient, queryOptions } from '@tanstack/react-query';

// What an owner may have to act on. It isn't in the status the host streams, since counting a
// mirror's missing files is too slow to do several times a second, so an open tab asks for it.

const ASK_AGAIN_MS = 5000;

const clientsByApi = new WeakMap<HostAppAPI, QueryClient>();

/** Where the answers of the host behind `api` are kept. */
export function queryClientOf(api: HostAppAPI): QueryClient {
  let client = clientsByApi.get(api);
  if (!client) {
    client = createQueryClient();
    clientsByApi.set(api, client);
  }
  return client;
}

function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // The host is on this computer, so being offline must not pause asking it.
        networkMode: 'always',
        refetchInterval: ASK_AGAIN_MS,
        // It asks again soon anyway.
        retry: false,
      },
    },
  });
}

/** How this mirror's copy of the library is doing. */
export function mirrorStatusQuery(api: HostAppAPI) {
  return queryOptions({ queryFn: () => api.getMirrorStatus(), queryKey: ['mirror-status'] });
}

/** The edits that wait on this primary for an owner, and devices whose edits failed. */
export function notesForOwnerQuery(api: HostAppAPI) {
  return queryOptions({ queryFn: () => api.getNotesForOwner(), queryKey: ['notes-for-owner'] });
}

/** Why a query failed, or `null` if it didn't. */
export function queryErrorMessage(error: Error | null): string | null {
  return error && mainProcessErrorMessage(error);
}
