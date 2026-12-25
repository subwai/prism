import { useHostChange } from '#data/hosts/use-host-change';
import { Button, ConfirmDialog } from '@prism/design-system';
import type { LucideIcon } from 'lucide-react';
import { type ReactNode, useState } from 'react';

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
  const { busy, error, run } = useHostChange();

  async function confirm() {
    if (await run(action)) {
      onDone();
    }
  }

  return (
    <ConfirmDialog
      busy={busy}
      confirmLabel={label}
      error={error}
      title={title}
      typeToConfirm={typeToConfirm}
      onCancel={onClose}
      onConfirm={() => {
        confirm().catch(() => null);
      }}
    >
      {children}
    </ConfirmDialog>
  );
}
