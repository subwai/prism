import { useHostChange } from '#data/hosts/use-host-change';
import {
  Button,
  Dialog,
  DialogFooter,
  DialogTitle,
  Spinner,
  TextField,
} from '@prism/design-system';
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
  onOpen,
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
  /** Called as the dialog opens, to start its own fields again. */
  onOpen?: () => void;
}) {
  const titleId = useId();
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState('');
  const { busy, clearError, error, run } = useHostChange();

  function open() {
    setTyped('');
    clearError();
    onOpen?.();
    setConfirming(true);
  }

  async function confirm() {
    if (await run(action)) {
      setConfirming(false);
      onDone();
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
