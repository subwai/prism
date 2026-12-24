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

interface HostChange {
  action: () => Promise<void>;
  /** What the change means, shown in the dialog. */
  children: ReactNode;
  /** The change in a few words, on the buttons for it. */
  label: string;
  title: string;
  /** What the owner has to type first, for a change that can replace or delete their files. */
  typeToConfirm?: string;
  /** Called once the change is made. */
  onDone: () => void;
}

/** A button for a change to a host that an owner has to confirm first. */
export function ConfirmedHostAction({
  action,
  children,
  icon: Icon,
  label,
  title,
  typeToConfirm,
  onDone,
  onOpen,
}: HostChange & {
  icon: LucideIcon;
  /** Called as the dialog opens, to start its own fields again. */
  onOpen?: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <Button
        onClick={() => {
          onOpen?.();
          setConfirming(true);
        }}
      >
        <Icon />
        {label}…
      </Button>
      {confirming && (
        <ConfirmHostChangeDialog
          action={action}
          label={label}
          title={title}
          typeToConfirm={typeToConfirm}
          onClose={() => setConfirming(false)}
          onDone={() => {
            setConfirming(false);
            onDone();
          }}
        >
          {children}
        </ConfirmHostChangeDialog>
      )}
    </>
  );
}

/** Explains a change to a host before making it, and stays open with the reason if it fails. */
export function ConfirmHostChangeDialog({
  action,
  children,
  label,
  title,
  typeToConfirm,
  onClose,
  onDone,
}: HostChange & { onClose: () => void }) {
  const titleId = useId();
  const [typed, setTyped] = useState('');
  const { busy, error, run } = useHostChange();

  async function confirm() {
    if (await run(action)) {
      onDone();
    }
  }

  const isConfirmed = typeToConfirm === undefined || typed.trim() === typeToConfirm;
  return (
    <Dialog labelledBy={titleId} onClose={onClose} size="small">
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
      {error && (
        <p role="alert" className="text-danger text-sm">
          {error}
        </p>
      )}
      <DialogFooter>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || !isConfirmed} onClick={confirm}>
          {busy && <Spinner />}
          {label}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
