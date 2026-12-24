import { formatHostActionError } from '#data/hosts/host-formatting';
import {
  Button,
  Dialog,
  DialogFooter,
  DialogTitle,
  Spinner,
  TextField,
} from '@prism/design-system';
import { errorMessage } from '@prism/shared';
import type { LucideIcon } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';

/**
 * A button for a change to a host that an owner has to confirm first, in a dialog that explains it
 * and stays open with the reason if it fails.
 */
export function ConfirmedHostAction({
  action,
  children,
  icon: Icon,
  label,
  title,
  typeToConfirm,
  onDone,
}: {
  action: () => Promise<void>;
  /** What the change means, shown in the dialog. */
  children: ReactNode;
  icon: LucideIcon;
  /** The change in a few words, on both buttons. */
  label: string;
  title: string;
  /** What the owner has to type first, for a change that can replace or delete their files. */
  typeToConfirm?: string;
  onDone: () => void;
}) {
  const titleId = useId();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);

  function open() {
    setTyped('');
    setError(null);
    setConfirming(true);
  }

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await action();
      setConfirming(false);
      onDone();
    } catch (error_) {
      setError(formatHostActionError(errorMessage(error_)));
    } finally {
      setBusy(false);
    }
  }

  const isConfirmed = typeToConfirm === undefined || typed.trim() === typeToConfirm;
  return (
    <>
      <Button onClick={open}>
        <Icon />
        {label}…
      </Button>
      {confirming && (
        <Dialog labelledBy={titleId} onClose={() => setConfirming(false)} size="small">
          <DialogTitle id={titleId}>{title}</DialogTitle>
          {children}
          {typeToConfirm !== undefined && (
            <TextField
              label={`Type “${typeToConfirm}” to confirm`}
              value={typed}
              onChange={setTyped}
              autoFocus
            />
          )}
          {error && <p className="text-danger text-sm">{error}</p>}
          <DialogFooter>
            <Button onClick={() => setConfirming(false)}>Cancel</Button>
            <Button variant="primary" disabled={busy || !isConfirmed} onClick={confirm}>
              {busy && <Spinner />}
              {label}
            </Button>
          </DialogFooter>
        </Dialog>
      )}
    </>
  );
}
