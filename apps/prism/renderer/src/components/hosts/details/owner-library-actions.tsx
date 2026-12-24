import { HandOverButton } from '#components/hosts/details/hand-over-button';
import { BecomeMirrorButton } from '#components/hosts/roles/become-mirror-button';
import { MakeMirrorRow } from '#components/hosts/roles/make-mirror-row';
import { MakePrimaryButton } from '#components/hosts/roles/make-primary-button';
import { useSavedHosts } from '#data/hosts/host-stores';
import { primariesToMirror, primaryOfLibraryOn } from '#data/hosts/mirror-choices';
import { Button } from '@prism/design-system';
import type { HostStatusInfo, SavedHost } from '@prism/shared';
import { HardDrive } from 'lucide-react';

/**
 * An owner's actions on the host's library: picking its folder, handing it this Mac's catalog of
 * the library on the share, and making the host the library's primary while it only shares the
 * library for viewing. A host may also become a mirror of another primary's library.
 */
export function OwnerLibraryActions({
  host,
  libraryId,
  status,
  onPickFolder,
  onRefresh,
}: {
  host: SavedHost;
  libraryId: string | null;
  status: HostStatusInfo;
  onPickFolder: () => void;
  onRefresh: () => void;
}) {
  const { hosts } = useSavedHosts();
  const primary = primaryOfLibraryOn(hosts, host.hostId);
  if (status.role === 'mirror') {
    // Its library is the primary's, in the folder it was given.
    return null;
  }
  return (
    <>
      <div className="border-separator flex items-center justify-between gap-2 border-t pt-3">
        <span className="text-label-secondary text-sm">
          {libraryId
            ? 'Change which folder on this host serves your library.'
            : 'Pick a library folder on this host’s disks to begin indexing.'}
        </span>
        <Button onClick={onPickFolder}>
          <HardDrive />
          {libraryId ? 'Change library folder…' : 'Choose library folder…'}
        </Button>
      </div>
      {libraryId && (
        <div className="border-separator flex items-center justify-between gap-2 border-t pt-3">
          <span className="text-label-secondary text-sm">
            Already opened this library from a share on this Mac? Hand its catalog over, so the host
            doesn’t read every photo again.
          </span>
          <HandOverButton hostId={host.hostId} direction="to-host" />
        </div>
      )}
      {libraryId && (
        <div className="border-separator flex items-center justify-between gap-2 border-t pt-3">
          <span className="text-label-secondary text-sm">
            Opening this library from its share on this Mac too? Hand the host’s catalog over, so
            this Mac doesn’t read every photo again.
          </span>
          <HandOverButton hostId={host.hostId} direction="from-host" />
        </div>
      )}
      {status.role === 'read-only' && primary && (
        <div className="border-separator flex items-center justify-between gap-2 border-t pt-3">
          <span className="text-label-secondary text-sm">
            {primary.displayName} is this library’s primary, which takes the edits. This host only
            shows the files in its own folder.
          </span>
          {primary.role === 'owner' && (
            <BecomeMirrorButton oldPrimary={host} primary={primary} onDone={onRefresh} />
          )}
        </div>
      )}
      {status.role === 'read-only' && libraryId && !primary && (
        <div className="border-separator flex items-center justify-between gap-2 border-t pt-3">
          <span className="text-label-secondary text-sm">
            This host shares the library for viewing. Make it the primary to edit through it.
          </span>
          <MakePrimaryButton hostId={host.hostId} hostName={host.displayName} onDone={onRefresh} />
        </div>
      )}
      {status.role === 'read-only' &&
        primariesToMirror(hosts, host.hostId).map((other) => (
          <MakeMirrorRow key={other.hostId} host={host} primary={other} onDone={onRefresh} />
        ))}
    </>
  );
}
