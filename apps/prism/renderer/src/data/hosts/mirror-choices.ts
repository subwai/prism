import type { SavedHost } from '@prism/shared';

/** The primaries whose library `hostId` could mirror: this Mac has to be an owner of them. */
export function primariesToMirror(hosts: readonly SavedHost[], hostId: string): SavedHost[] {
  return hosts.filter(
    (host) => host.hostId !== hostId && host.hostRole === 'primary' && host.role === 'owner',
  );
}
