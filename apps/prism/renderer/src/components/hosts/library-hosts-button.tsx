import { LibraryHostsDialog } from '#components/hosts/library-hosts-dialog';
import { IconButton } from '@prism/design-system';
import { Server } from 'lucide-react';
import { useState } from 'react';

/** Sidebar title-bar button that opens the `Library hosts` management dialog. */
export function LibraryHostsButton({ hostId = null }: { hostId?: string | null }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <IconButton label="Library hosts" onClick={() => setOpen(true)}>
        <Server />
      </IconButton>
      {open && <LibraryHostsDialog initialHostId={hostId} onClose={() => setOpen(false)} />}
    </>
  );
}
