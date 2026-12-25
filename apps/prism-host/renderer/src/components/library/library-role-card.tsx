import { MakeMirrorDialog } from '#components/library/make-mirror-dialog';
import { useHostChange } from '#use-host-change';
import { Badge, Button, ConfirmDialog } from '@prism/design-system';
import type { HostAppAPI, HostControlStatus } from '@prism/host-ipc';
import { HOST_ROLE_LABELS } from '@prism/shared';
import { PenLine } from 'lucide-react';
import { useState } from 'react';

/** What the host's role means for its library, in a sentence or two. */
function describeRole({ libraryId, role }: HostControlStatus): string {
  switch (role) {
    case 'read-only': {
      return libraryId
        ? 'This host shares the library for viewing. Make it the primary to edit through it, or a mirror to keep a copy of another host’s library.'
        : 'Choose a library folder to make this host its primary, or make it a mirror, which keeps a copy of another host’s library.';
    }
    case 'primary': {
      return 'This host writes the edits and added photos of paired devices into the library.';
    }
    case 'mirror': {
      return 'This host keeps its own copy of the library, and follows every change on the primary.';
    }
    // No default
  }
}

/** The host's part in keeping its library, and ways to make it a primary or a mirror. */
export function LibraryRoleCard({ api, status }: { api: HostAppAPI; status: HostControlStatus }) {
  const { busy, clearError, error, run } = useHostChange();
  const [isConfirming, setIsConfirming] = useState(false);
  const [isMakingMirror, setIsMakingMirror] = useState(false);

  const makePrimary = async (): Promise<void> => {
    if (await run(() => api.makePrimary())) {
      setIsConfirming(false);
    }
  };

  return (
    <section
      aria-label="Library role"
      className="border-separator bg-fill rounded-card flex flex-col gap-2 border p-3.5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <PenLine size={15} className="text-label-secondary" />
          <h2 className="eyebrow">Library Role</h2>
        </div>
        <Badge>{HOST_ROLE_LABELS[status.role]}</Badge>
      </div>
      <div className="flex items-center justify-between gap-3">
        <p className="text-label-secondary text-sm">{describeRole(status)}</p>
        {status.role === 'read-only' && (
          <div className="flex shrink-0 gap-2">
            <Button onClick={() => setIsMakingMirror(true)}>Make Mirror…</Button>
            {status.libraryId && (
              <Button
                onClick={() => {
                  clearError();
                  setIsConfirming(true);
                }}
              >
                Make Primary…
              </Button>
            )}
          </div>
        )}
      </div>
      {isMakingMirror && (
        <MakeMirrorDialog api={api} status={status} onClose={() => setIsMakingMirror(false)} />
      )}
      {isConfirming && (
        <ConfirmDialog
          busy={busy}
          error={error}
          onCancel={() => setIsConfirming(false)}
          onConfirm={() => {
            makePrimary().catch(() => null);
          }}
          title={`Make “${status.name}” the Library’s Primary?`}
          confirmLabel="Make Primary"
          busyLabel="Making Primary…"
          variant="primary"
        >
          <p className="text-label-secondary">
            This host will start writing edits into the library: ratings, renames, moves to Prism’s
            Trash and added photos, from every paired owner and member. It will be the only host
            that writes into the library. Open the library again in Prism to start editing it.
          </p>
        </ConfirmDialog>
      )}
    </section>
  );
}
