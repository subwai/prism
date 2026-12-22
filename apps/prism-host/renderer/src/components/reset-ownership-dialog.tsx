import { Button, Dialog, DialogFooter, DialogTitle } from '@prism/design-system';
import { useId } from 'react';

interface ResetOwnershipDialogProps {
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

/** Confirmation `<dialog>` before revoking all owners and opening a fresh setup code. */
export function ResetOwnershipDialog({
  busy,
  error,
  onCancel,
  onConfirm,
}: ResetOwnershipDialogProps) {
  const titleId = useId();
  const descriptionId = useId();

  return (
    <Dialog labelledBy={titleId} describedBy={descriptionId} onClose={onCancel} size="small">
      <DialogTitle id={titleId}>Reset Host Ownership?</DialogTitle>
      <p id={descriptionId} className="text-label-secondary text-sm leading-relaxed">
        This revokes every active owner device on this Prism Host and opens a fresh one-time setup
        code so a new owner can pair. Member and viewer devices keep their access until revoked.
      </p>
      {error && (
        <p role="alert" className="rounded-field bg-danger-fill text-danger px-2.5 py-1.5 text-sm">
          {error}
        </p>
      )}
      <DialogFooter>
        <Button disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="danger" disabled={busy} onClick={onConfirm}>
          {busy ? 'Resetting…' : 'Reset Ownership'}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
