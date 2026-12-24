import { ErrorText } from '#components/error-text';
import { Button, Dialog, DialogFooter, DialogTitle } from '@prism/design-system';
import { useId } from 'react';

interface MakePrimaryDialogProps {
  busy: boolean;
  error: string | null;
  hostName: string;
  onCancel: () => void;
  onConfirm: () => void;
}

/** Asks before the host starts writing into its library, as the library's primary. */
export function MakePrimaryDialog({
  busy,
  error,
  hostName,
  onCancel,
  onConfirm,
}: MakePrimaryDialogProps) {
  const titleId = useId();
  const descriptionId = useId();

  return (
    <Dialog labelledBy={titleId} describedBy={descriptionId} onClose={onCancel} size="small">
      <DialogTitle id={titleId}>Make “{hostName}” the Library’s Primary?</DialogTitle>
      <p id={descriptionId} className="text-label-secondary text-sm leading-relaxed">
        This host will start writing edits into the library: ratings, renames, moves to Prism’s
        Trash and added photos, from every paired owner and member. It will be the only host that
        writes into the library. Open the library again in Prism to start editing it.
      </p>
      {error && <ErrorText>{error}</ErrorText>}
      <DialogFooter>
        <Button disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="primary" disabled={busy} onClick={onConfirm}>
          {busy ? 'Making Primary…' : 'Make Primary'}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
