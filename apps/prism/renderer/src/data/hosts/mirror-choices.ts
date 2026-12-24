import type { SavedHost } from '@prism/shared';

/**
 * The primaries whose library `hostId` could mirror: this Mac has to be an owner of them. Not the
 * primary of the library it already has, which would put a second copy on the same host.
 */
export function primariesToMirror(hosts: readonly SavedHost[], hostId: string): SavedHost[] {
  const alreadyHas = primaryOfLibraryOn(hosts, hostId)?.hostId;
  return hosts.filter(
    (host) =>
      host.hostId !== hostId &&
      host.hostId !== alreadyHas &&
      host.hostRole === 'primary' &&
      host.role === 'owner',
  );
}

/** The primary of the library that `hostId` has, if this Mac is paired with it as well. */
export function primaryOfLibraryOn(hosts: readonly SavedHost[], hostId: string): SavedHost | null {
  const libraryId = hosts.find((host) => host.hostId === hostId)?.libraryId;
  if (!libraryId) {
    return null;
  }
  return hosts.find((host) => host.hostRole === 'primary' && host.libraryId === libraryId) ?? null;
}
