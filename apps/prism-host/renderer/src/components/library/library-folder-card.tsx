import { Button, FolderPickerDialog } from '@prism/design-system';
import type { HostAppAPI, HostControlStatus } from '@prism/host-ipc';
import { mainProcessErrorMessage } from '@prism/shared';
import { FolderOpen } from 'lucide-react';
import { useState } from 'react';

/** The folder the host serves, and a picker to choose another. A mirror's folder is fixed. */
export function LibraryFolderCard({
  api,
  onChoosing,
  onChosen,
  status,
}: {
  api: HostAppAPI;
  /** Called as the picker opens. */
  onChoosing: () => void;
  /** Called once the host has the new folder. */
  onChosen: () => void;
  status: HostControlStatus;
}) {
  const [isChoosing, setIsChoosing] = useState(false);
  return (
    <section className="border-separator bg-fill rounded-card flex flex-col gap-2 border p-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FolderOpen size={15} className="text-label-secondary" />
          <h2 className="eyebrow">Library Folder</h2>
        </div>
        {status.role !== 'mirror' && (
          <Button
            onClick={() => {
              onChoosing();
              setIsChoosing(true);
            }}
          >
            Choose Folder…
          </Button>
        )}
      </div>
      <p className="text-label truncate text-sm select-text">
        {status.libraryRootPath ?? 'No library folder configured yet.'}
      </p>
      {isChoosing && (
        <FolderPickerDialog
          title="Choose Library Folder"
          confirmLabel="Use This Folder"
          source={{
            browseFolders: api.browseFolders,
            describeError: mainProcessErrorMessage,
          }}
          initialFolderPath={status.libraryRootPath}
          isMac={api.platform === 'darwin'}
          onChoose={async (folderPath) => {
            await api.setLibraryRoot(folderPath);
            onChosen();
            setIsChoosing(false);
          }}
          onClose={() => setIsChoosing(false)}
        />
      )}
    </section>
  );
}
