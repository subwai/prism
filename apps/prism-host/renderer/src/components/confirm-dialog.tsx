import { ErrorText } from '#components/error-text';
import { Button, Dialog, DialogFooter, DialogTitle } from '@prism/design-system';
import { type ReactNode, useId } from 'react';

/** Asks before a change to the host, saying what it means, and stays open while it is made. */
export function ConfirmDialog({
  busy,
  busyLabel,
  children,
  confirmLabel,
  error,
  title,
  variant,
  onCancel,
  onConfirm,
}: {
  /** The change is under way, so neither button can be pressed. */
  busy: boolean;
  /** The confirming button's label while the change is under way. */
  busyLabel: string;
  /** What the change means. */
  children: ReactNode;
  /** The change in a few words, on the confirming button. */
  confirmLabel: string;
  /** Why the change failed, which leaves the dialog open. */
  error: string | null;
  title: string;
  /** `danger` for a change that takes something away. */
  variant: 'danger' | 'primary';
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const titleId = useId();
  const descriptionId = useId();
  return (
    <Dialog labelledBy={titleId} describedBy={descriptionId} onClose={onCancel} size="small">
      <DialogTitle id={titleId}>{title}</DialogTitle>
      <p id={descriptionId} className="text-label-secondary text-sm leading-relaxed">
        {children}
      </p>
      {error && <ErrorText>{error}</ErrorText>}
      <DialogFooter>
        <Button disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button variant={variant} disabled={busy} onClick={onConfirm}>
          {busy ? busyLabel : confirmLabel}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
