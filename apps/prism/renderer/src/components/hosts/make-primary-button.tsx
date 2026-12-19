import { formatHostActionError } from '#data/hosts/host-formatting';
import { Button, Dialog, DialogFooter, DialogTitle } from '@prism/design-system';
import { errorMessage } from '@prism/shared';
import { PenLine } from 'lucide-react';
import { useId, useState } from 'react';

/**
 * An owner's button to make a host its library's primary, while the library has none, after
 * confirming: from then on the host writes the edits and added photos of every paired Mac into
 * the library. Moving the primary to another host later is a separate step.
 */
export function MakePrimaryButton({
  hostId,
  hostName,
  onDone,
}: {
  hostId: string;
  hostName: string;
  onDone: () => void;
}) {
  const titleId = useId();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function makePrimary() {
    setBusy(true);
    setError(null);
    try {
      await globalThis.app.hosts.makePrimary(hostId);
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
        <PenLine />
        Make Primary…
      </Button>
      {confirming && (
        <Dialog labelledBy={titleId} onClose={() => setConfirming(false)} size="small">
          <DialogTitle id={titleId}>Make “{hostName}” the library’s primary?</DialogTitle>
          <p>
            This host will start writing edits into the library: ratings, renames, moves to Prism’s
            Trash and added photos from every paired Mac that can edit. It will be the only host
            that writes into the library.
          </p>
          <p className="text-label-secondary">
            Open the library again on this Mac to start editing it.
          </p>
          {error && <p className="text-danger text-sm">{error}</p>}
          <DialogFooter>
            <Button onClick={() => setConfirming(false)}>Cancel</Button>
            <Button variant="primary" disabled={busy} onClick={makePrimary}>
              Make Primary
            </Button>
          </DialogFooter>
        </Dialog>
      )}
    </>
  );
}
