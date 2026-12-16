import { useFolderPin } from '#data/activity/activity-store';
import type { PinFolderOutcome } from '#data/pinned-originals/pin-folder';
import { Button, IconButton, Toast } from '@prism/design-system';
import { Pin } from 'lucide-react';
import { useState } from 'react';
import { useFetcher } from 'react-router';

/**
 * The toolbar's toggle that keeps the originals of the folder `folderId`, of a library on a host,
 * on this Mac, so they open when no host can be reached. It shows pressed while the folder is
 * pinned, and at once as the user clicks, before the worker reports it. Inside a pinned folder it
 * shows pressed and can't be clicked, as the folder above already keeps it. A failure is said in a
 * toast until the user has read it.
 */
export function PinFolderButton({ folderId }: { folderId: string }) {
  const fetcher = useFetcher<PinFolderOutcome>();
  const [readOutcome, setReadOutcome] = useState<PinFolderOutcome | null>(null);
  const pin = useFolderPin(folderId);
  const submitted = fetcher.formData?.get('isPinned');
  const isPinned = submitted === undefined ? pin !== 'not-pinned' : submitted === 'true';
  const outcome = fetcher.data;
  return (
    <>
      <IconButton
        label={
          pin === 'inside-pinned'
            ? 'Originals Kept on This Mac by a Folder Above'
            : 'Keep Originals on This Mac'
        }
        pressed={isPinned}
        disabled={pin === 'inside-pinned' || fetcher.state !== 'idle'}
        onClick={() =>
          fetcher.submit(
            { folderId, intent: 'pin-folder', isPinned: String(!isPinned) },
            { action: '/library', method: 'post' },
          )
        }
      >
        <Pin />
      </IconButton>
      {outcome?.kind === 'failed' && outcome !== readOutcome && (
        <Toast tone="warning">
          <span className="flex items-center gap-4">
            <span>{outcome.error}</span>
            <Button onClick={() => setReadOutcome(outcome)}>OK</Button>
          </span>
        </Toast>
      )}
    </>
  );
}
