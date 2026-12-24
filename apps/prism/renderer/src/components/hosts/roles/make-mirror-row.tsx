import { ConfirmHostChangeDialog } from '#components/hosts/confirmed-host-action';
import { HostFolderPickerDialog } from '#components/hosts/host-folder-picker-dialog';
import { Button } from '@prism/design-system';
import { describeTakingOverCopy, type SavedHost } from '@prism/shared';
import { Copy } from 'lucide-react';
import { startTransition, useState } from 'react';

/**
 * An owner's offer to make `host` a mirror of `primary`'s library. The owner picks where the copy
 * goes, and Prism makes the folder, or a folder that already is a copy, which they then confirm.
 * Prism pairs the two hosts itself.
 */
export function MakeMirrorRow({
  host,
  primary,
  onDone,
}: {
  host: SavedHost;
  primary: SavedHost;
  onDone: () => void;
}) {
  const [picking, setPicking] = useState(false);
  const [isExistingCopy, setIsExistingCopy] = useState(false);
  // The copy that waits for the owner to confirm it, or `null`.
  const [copyToConfirm, setCopyToConfirm] = useState<string | null>(null);
  const libraryName = primary.libraryName ?? 'the library';

  function makeMirror(location: string): Promise<void> {
    return globalThis.app.hosts.makeMirror({
      hostId: host.hostId,
      isExistingCopy,
      location,
      primaryHostId: primary.hostId,
    });
  }

  async function chooseFolder(folderPath: string) {
    if (isExistingCopy) {
      setCopyToConfirm(folderPath);
    } else {
      await makeMirror(folderPath);
      onDone();
    }
    setPicking(false);
  }

  function pickFolder() {
    startTransition(() => {
      setIsExistingCopy(false);
      setPicking(true);
    });
  }

  return (
    <div className="border-separator flex items-center justify-between gap-2 border-t pt-3">
      <span className="text-label-secondary text-sm">
        Keep a second copy of “{libraryName}” from {primary.displayName} on this host. It follows
        every change on its own.
      </span>
      <Button onClick={pickFolder}>
        <Copy />
        Make Mirror…
      </Button>
      {picking && (
        <HostFolderPickerDialog
          hostId={host.hostId}
          title={`Choose where ${host.displayName} keeps its copy`}
          description={`Prism makes a new folder for “${libraryName}” in the place you pick, and leaves everything else there alone.${
            host.libraryId
              ? ` ${host.displayName} stops sharing the library it has now, whose files stay as they are.`
              : ''
          }`}
          checkbox={{
            checked: isExistingCopy,
            label: 'The folder I pick is already a copy of this library',
            onChange: setIsExistingCopy,
          }}
          confirmLabel={isExistingCopy ? 'Continue' : 'Make Mirror'}
          onChoose={chooseFolder}
          onClose={() => setPicking(false)}
        />
      )}
      {copyToConfirm !== null && (
        <ConfirmHostChangeDialog
          action={() => makeMirror(copyToConfirm)}
          label="Make Mirror"
          title="Use This Copy for the Mirror?"
          onClose={() => setCopyToConfirm(null)}
          onDone={() => {
            setCopyToConfirm(null);
            onDone();
          }}
        >
          <p>{describeTakingOverCopy(copyToConfirm)}</p>
        </ConfirmHostChangeDialog>
      )}
    </div>
  );
}
