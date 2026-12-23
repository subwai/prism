import { HostFolderPickerDialog } from '#components/hosts/host-folder-picker-dialog';
import type { SavedHost, SetHostLibraryRootResult } from '@prism/shared';

/** Lets an owner pick the folder on a host's disks that holds the library it shares. */
export function ChooseLibraryFolderDialog({
  host,
  onSelected,
  onClose,
}: {
  host: Pick<SavedHost, 'displayName' | 'hostId'>;
  onSelected: (result: SetHostLibraryRootResult) => void;
  onClose: () => void;
}) {
  return (
    <HostFolderPickerDialog
      hostId={host.hostId}
      title={`Choose library folder on ${host.displayName}`}
      description={`Pick the folder on ${host.displayName}’s disks that holds your photos. Prism Host reads it without modifying your files.`}
      confirmLabel="Use this folder"
      onConfirm={async (path) => {
        onSelected(await globalThis.app.hosts.setLibraryRoot({ hostId: host.hostId, path }));
      }}
      onClose={onClose}
    />
  );
}
