import { addPhotosMessage, type AddPhotosOutcome } from '#data/outbox/add-photos';
import { Button, IconButton, Toast } from '@prism/design-system';
import { ImagePlus } from 'lucide-react';
import { useState } from 'react';
import { useFetcher } from 'react-router';

/**
 * The toolbar's button to add photos and videos to the folder `folderId` of a library on a host.
 * The main process asks which, and they show in the folder at once and upload in the background.
 * Files it leaves out, or a failure, are said in a toast until the user has read it.
 */
export function AddPhotosButton({ folderId }: { folderId: string }) {
  const fetcher = useFetcher<AddPhotosOutcome>();
  const [readOutcome, setReadOutcome] = useState<AddPhotosOutcome | null>(null);
  const outcome = fetcher.data;
  const message = outcome && outcome !== readOutcome ? addPhotosMessage(outcome) : null;
  return (
    <>
      <IconButton
        label="Add Photos…"
        disabled={fetcher.state !== 'idle'}
        onClick={() =>
          fetcher.submit({ folderId, intent: 'add-photos' }, { action: '/library', method: 'post' })
        }
      >
        <ImagePlus />
      </IconButton>
      {message && (
        <Toast tone={outcome?.kind === 'failed' ? 'warning' : 'info'}>
          <span className="flex items-center gap-4">
            <span>{message}</span>
            <Button onClick={() => setReadOutcome(outcome ?? null)}>OK</Button>
          </span>
        </Toast>
      )}
    </>
  );
}
