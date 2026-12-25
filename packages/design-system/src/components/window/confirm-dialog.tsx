import { Button } from '#components/buttons/button';
import { ErrorNotice } from '#components/feedback/error-notice';
import { Spinner } from '#components/feedback/spinner';
import { TextField } from '#components/fields/text-field';
import { Dialog, DialogFooter, DialogTitle } from '#components/window/dialog';
import { type ReactNode, useId, useState } from 'react';

/**
 * Small modal dialog that explains a change before making it, stays open with any error if it
 * fails, and optionally asks the user to type a word to confirm.
 */
export function ConfirmDialog({
  busy = false,
  busyLabel,
  children,
  confirmLabel,
  error,
  title,
  typeToConfirm,
  variant = 'primary',
  onCancel,
  onConfirm,
}: {
  /** The change is under way, so neither button can be pressed. */
  busy?: boolean;
  /** The confirming button's label while the change is under way. */
  busyLabel?: string;
  /** What the change means. */
  children: ReactNode;
  /** The change in a few words, on the confirming button. */
  confirmLabel: string;
  /** Why the change failed, which leaves the dialog open. */
  error?: string | null;
  title: string;
  /** Text the user must type first before the confirming button enables. */
  typeToConfirm?: string;
  /** `danger` for a change that takes something away. */
  variant?: 'danger' | 'primary';
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const [typed, setTyped] = useState('');
  const isConfirmed = typeToConfirm === undefined || typed.trim() === typeToConfirm;

  return (
    <Dialog labelledBy={titleId} describedBy={descriptionId} onClose={onCancel} size="small">
      <DialogTitle id={titleId}>{title}</DialogTitle>
      <div id={descriptionId} className="flex flex-col gap-3 text-sm leading-relaxed">
        {children}
      </div>
      {typeToConfirm !== undefined && (
        <TextField
          label={`Type “${typeToConfirm}” to confirm`}
          value={typed}
          onChange={setTyped}
          autoFocus
        />
      )}
      {error && <ErrorNotice>{error}</ErrorNotice>}
      <DialogFooter>
        <Button disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button variant={variant} disabled={busy || !isConfirmed} onClick={onConfirm}>
          {busy && <Spinner />}
          {busy && busyLabel ? busyLabel : confirmLabel}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
