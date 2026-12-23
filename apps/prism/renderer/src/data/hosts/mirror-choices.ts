import type { SavedHost } from '@prism/shared';

/** The primaries whose library `hostId` could mirror: this Mac has to be an owner of them. */
export function primariesToMirror(hosts: readonly SavedHost[], hostId: string): SavedHost[] {
  return hosts.filter(
    (host) => host.hostId !== hostId && host.hostRole === 'primary' && host.role === 'owner',
  );
}

/** The primary that the mirror `hostId` copies, if this Mac is paired with it as well. */
export function primaryOfMirror(hosts: readonly SavedHost[], hostId: string): SavedHost | null {
  const libraryId = hosts.find((host) => host.hostId === hostId)?.libraryId;
  return hosts.find((host) => host.hostRole === 'primary' && host.libraryId === libraryId) ?? null;
}
