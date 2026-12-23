import { loadFolderListing } from '#components/folder-picker/folder-listing';
import { FolderPicker, type PickerLocation } from '#components/folder-picker/folder-picker';
import { pathToLookInside } from '#components/folder-picker/typed-path';
import { Dialog, DialogTitle, LoadingState } from '@prism/design-system';
import type { HostAppAPI } from '@prism/host-ipc';
import { Suspense, useId, useState } from 'react';

interface FolderPickerDialogProps {
  api: HostAppAPI;
  /** The folder to start in, such as the library's current one, or `null` for the drives. */
  initialFolderPath: string | null;
  onClose: () => void;
  /** Called once the host has taken the chosen folder as its library. */
  onSelected: () => void;
}

/**
 * Asks for the folder that holds the library, out of those on the host's own disks. The host
 * lists them, not this window, since the host may run as a system service that can read other
 * folders than the person signed in. That is also why it isn't the system's own folder dialog.
 */
export function FolderPickerDialog({
  api,
  initialFolderPath,
  onClose,
  onSelected,
}: FolderPickerDialogProps) {
  const titleId = useId();
  // Kept out here, as React starts a component over when it has to wait on its first render,
  // which in the picker itself would ask the host for the folders again each time.
  const [location, setLocation] = useState<PickerLocation>(() => ({
    listing: loadFolderListing(api, initialFolderPath),
    typedPath: pathToLookInside(initialFolderPath ?? ''),
  }));

  return (
    <Dialog labelledBy={titleId} onClose={onClose} size="medium">
      <div className="flex h-full flex-col gap-3 p-4">
        <DialogTitle id={titleId}>Choose Library Folder</DialogTitle>
        <Suspense fallback={<LoadingState label="Reading folders…" />}>
          <FolderPicker
            api={api}
            location={location}
            onClose={onClose}
            onLocationChange={setLocation}
            onSelected={onSelected}
          />
        </Suspense>
      </div>
    </Dialog>
  );
}
