import { formatHostActionError } from '#data/hosts/host-formatting';
import { Button, Dialog, DialogFooter, DialogTitle, Spinner } from '@prism/design-system';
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
  onDone,
}: {
  action: () => Promise<void>;
  /** What the change means, shown in the dialog. */
  children: ReactNode;
  icon: LucideIcon;
  /** The change in a few words, on both buttons. */
  label: string;
  title: string;
  onDone: () => void;
}) {
  const titleId = useId();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  return (
    <>
      <Button onClick={() => setConfirming(true)}>
        <Icon />
        {label}…
      </Button>
      {confirming && (
        <Dialog labelledBy={titleId} onClose={() => setConfirming(false)} size="small">
          <DialogTitle id={titleId}>{title}</DialogTitle>
          {children}
          {error && <p className="text-danger text-sm">{error}</p>}
          <DialogFooter>
            <Button onClick={() => setConfirming(false)}>Cancel</Button>
            <Button variant="primary" disabled={busy} onClick={confirm}>
              {busy && <Spinner />}
              {label}
            </Button>
          </DialogFooter>
        </Dialog>
      )}
    </>
  );
}
