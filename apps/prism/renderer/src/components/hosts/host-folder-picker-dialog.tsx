import { FolderPickerDialog } from '@prism/design-system';
import { mainProcessErrorMessage } from '@prism/shared';
import type { ComponentProps } from 'react';

/**
 * Lets an owner browse a paired Prism Host's own disks and pick a folder there, which `onChoose`
 * then puts to use.
 */
export function HostFolderPickerDialog({
  hostId,
  title,
  description,
  checkbox,
  confirmLabel,
  onChoose,
  onClose,
}: {
  hostId: string;
  title: string;
  description: string;
  checkbox?: ComponentProps<typeof FolderPickerDialog>['checkbox'];
  confirmLabel: string;
  onChoose: (folderPath: string) => Promise<void>;
  onClose: () => void;
}) {
  return (
    <FolderPickerDialog
      title={title}
      description={description}
      checkbox={checkbox}
      confirmLabel={confirmLabel}
      isMac={globalThis.app.platform === 'darwin'}
      source={{
        browseFolders: (folderPath) => globalThis.app.hosts.browseFolders(hostId, folderPath),
        describeError: mainProcessErrorMessage,
      }}
      onChoose={onChoose}
      onClose={onClose}
    />
  );
}
