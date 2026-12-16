import { MakePrimaryButton } from '#components/hosts/make-primary-button';
import { Button } from '@prism/design-system';
import type { HostStatusInfo, SavedHost } from '@prism/shared';
import { HardDrive } from 'lucide-react';

/**
 * An owner's actions on the host's library: picking its folder, and making the host the
 * library's primary while it only shares the library for viewing.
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
      {status.role === 'read-only' && libraryId && (
        <div className="border-separator flex items-center justify-between gap-2 border-t pt-3">
          <span className="text-label-secondary text-sm">
            This host shares the library for viewing. Make it the primary to edit through it.
          </span>
          <MakePrimaryButton hostId={host.hostId} hostName={host.displayName} onDone={onRefresh} />
        </div>
      )}
    </>
  );
}
