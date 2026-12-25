import { useHostChange } from '#use-host-change';
import { Button, ConfirmDialog } from '@prism/design-system';
import type { HostAppAPI } from '@prism/host-ipc';
import { ShieldAlert } from 'lucide-react';
import { useState } from 'react';

/** Lets someone at this computer take the host over when no owner's device is left. */
export function ResetOwnershipCard({ api }: { api: HostAppAPI }) {
  const [isConfirming, setIsConfirming] = useState(false);
  const { busy, clearError, error, run } = useHostChange();

  const resetOwnership = async (): Promise<void> => {
    if (await run(() => api.resetOwnership())) {
      setIsConfirming(false);
    }
  };

  return (
    <section className="border-danger-border/50 bg-danger-fill/40 rounded-card flex flex-wrap items-center justify-between gap-3 border p-3.5">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <ShieldAlert size={14} className="text-danger" />
          <h2 className="text-label text-sm font-semibold">Reset Ownership</h2>
        </div>
        <p className="text-label-secondary mt-0.5 text-xs">
          Lost access to every owner device? Revoke all owners and open a fresh setup code.
        </p>
      </div>
      <Button
        variant="danger"
        className="px-3 py-1.5 text-sm"
        onClick={() => {
          clearError();
          setIsConfirming(true);
        }}
      >
        Reset Ownership…
      </Button>
      {isConfirming && (
        <ConfirmDialog
          busy={busy}
          error={error}
          onCancel={() => setIsConfirming(false)}
          onConfirm={resetOwnership}
          title="Reset Host Ownership?"
          confirmLabel="Reset Ownership"
          busyLabel="Resetting…"
          variant="danger"
        >
          <p className="text-label-secondary">
            This revokes every active owner device on this Prism Host and opens a fresh one-time
            setup code so a new owner can pair. Member and viewer devices keep their access until
            revoked.
          </p>
        </ConfirmDialog>
      )}
    </section>
  );
}
