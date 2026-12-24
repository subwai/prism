import { LoadingState } from '#components/feedback/loading-state';
import { type FolderSource, loadFolderListing } from '#components/folder-picker/folder-listing';
import { FolderPicker, type PickerLocation } from '#components/folder-picker/folder-picker';
import type { PickerChoice } from '#components/folder-picker/picker-checkbox';
import { pathToLookInside } from '#components/folder-picker/typed-path';
import { Dialog, DialogTitle } from '#components/window/dialog';
import { Suspense, useId, useState } from 'react';

/**
 * Asks for a folder on a Prism Host's own disks. The host lists them, not this window, since it
 * may be another computer, or run as a system service that can read other folders than the
 * person signed in. That is also why it isn't the system's own folder dialog.
 */
export function FolderPickerDialog({
  title,
  description,
  checkbox,
  confirmLabel,
  source,
  initialFolderPath = null,
  isMac,
  onChoose,
  onClose,
}: {
  title: string;
  /** Says what the folder will be used for, when the title doesn't. */
  description?: string;
  /** A choice about the folder, shown below the folders. */
  checkbox?: PickerChoice;
  /** The button that uses the folder, such as "Use This Folder". */
  confirmLabel: string;
  source: FolderSource;
  /** The folder to start in, such as the one used now, or `null` for the places to start from. */
  initialFolderPath?: string | null;
  /** Whether this window is on macOS, whose key for going up a folder is another. */
  isMac: boolean;
  /** Puts the folder to use, then closes the dialog. If it rejects, the dialog says why. */
  onChoose: (folderPath: string) => Promise<void>;
  onClose: () => void;
}) {
  const titleId = useId();
  const descriptionId = useId();
  // Kept out here, as React starts a component over when it has to wait on its first render,
  // which in the picker itself would ask for the folders again each time.
  const [location, setLocation] = useState<PickerLocation>(() => ({
    listing: loadFolderListing(source, initialFolderPath),
    typedPath: pathToLookInside(initialFolderPath ?? ''),
  }));

  return (
    <Dialog
      labelledBy={titleId}
      describedBy={description ? descriptionId : undefined}
      onClose={onClose}
      size="medium"
    >
      <div className="flex h-full flex-col gap-3 p-4">
        <div className="flex flex-col gap-1">
          <DialogTitle id={titleId}>{title}</DialogTitle>
          {description && (
            <p id={descriptionId} className="text-label-secondary text-sm">
              {description}
            </p>
          )}
        </div>
        <Suspense fallback={<LoadingState label="Reading folders…" />}>
          <FolderPicker
            checkbox={checkbox}
            confirmLabel={confirmLabel}
            isMac={isMac}
            location={location}
            source={source}
            onChoose={onChoose}
            onClose={onClose}
            onLocationChange={setLocation}
          />
        </Suspense>
      </div>
    </Dialog>
  );
}
