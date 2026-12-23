import { HostFolderPickerDialog } from '#components/hosts/host-folder-picker-dialog';
import { Button } from '@prism/design-system';
import type { SavedHost } from '@prism/shared';
import { Copy } from 'lucide-react';
import { useState } from 'react';

/**
 * An owner's offer to make `host` a mirror of `primary`'s library. The owner only picks where the
 * copy goes: Prism makes the folder, and pairs the two hosts itself.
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
  const libraryName = primary.libraryName ?? 'the library';

  async function makeMirror(location: string) {
    await globalThis.app.hosts.makeMirror({
      hostId: host.hostId,
      location,
      primaryHostId: primary.hostId,
    });
    setPicking(false);
    onDone();
  }

  return (
    <div className="border-separator flex items-center justify-between gap-2 border-t pt-3">
      <span className="text-label-secondary text-sm">
        Keep a second copy of “{libraryName}” from {primary.displayName} on this host. It follows
        every change on its own.
      </span>
      <Button onClick={() => setPicking(true)}>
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
          confirmLabel="Make Mirror"
          onConfirm={makeMirror}
          onClose={() => setPicking(false)}
        />
      )}
    </div>
  );
}
