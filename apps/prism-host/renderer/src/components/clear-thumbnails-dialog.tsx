import { Button, Dialog, DialogFooter, DialogTitle } from '@prism/design-system';
import { useId } from 'react';

interface ClearThumbnailsDialogProps {
  busy: boolean;
  error: string | null;
  /** Whether the host makes every thumbnail again by itself once they are cleared. */
  makesAllThumbnails: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/** Asks before the host deletes the thumbnails it has stored. */
export function ClearThumbnailsDialog({
  busy,
  error,
  makesAllThumbnails,
  onCancel,
  onConfirm,
}: ClearThumbnailsDialogProps) {
  const titleId = useId();
  const descriptionId = useId();

  return (
    <Dialog labelledBy={titleId} describedBy={descriptionId} onClose={onCancel} size="small">
      <DialogTitle id={titleId}>Clear Thumbnails?</DialogTitle>
      <p id={descriptionId} className="text-label-secondary text-sm leading-relaxed">
        This deletes the thumbnails stored on this host. Your photos aren’t touched, and the devices
        you browse from keep their own copies.{' '}
        {makesAllThumbnails
          ? 'The host starts making them all again at once.'
          : 'The host makes a thumbnail again when someone views the photo.'}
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
          {busy ? 'Clearing…' : 'Clear Thumbnails'}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
