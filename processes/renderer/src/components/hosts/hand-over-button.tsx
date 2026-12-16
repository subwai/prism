import { formatHostActionError } from '#data/hosts/host-formatting';
import { Button } from '@prism/design-system';
import { errorMessage } from '@prism/shared';
import { DatabaseZap } from 'lucide-react';
import { useState } from 'react';

/**
 * An owner's button to hand this Mac's catalog of the library, as read over the share, to the
 * host, so the host doesn't read every photo again. Main asks which share folder holds the
 * library, and the activity panel shows how the hand-over goes.
 */
export function HandOverButton({ hostId }: { hostId: string }) {
  const [message, setMessage] = useState<string | null>(null);

  async function handOver() {
    setMessage(null);
    try {
      const started = await globalThis.app.handOver.start(hostId);
      switch (started.kind) {
        case 'cancelled': {
          return;
        }
        case 'started': {
          setMessage('Handing over. The activity panel shows how far it has got.');
          return;
        }
        case 'no-catalog': {
          setMessage(`This Mac has no catalog of “${started.folder}”. Open that folder first.`);
          return;
        }
        default: {
          started satisfies never;
        }
      }
    } catch (error) {
      setMessage(formatHostActionError(errorMessage(error)));
    }
  }

  return (
    <span className="flex flex-col items-end gap-1">
      <Button onClick={handOver}>
        <DatabaseZap />
        Hand Over Catalog…
      </Button>
      {message && (
        <span role="status" className="text-label-secondary text-sm">
          {message}
        </span>
      )}
    </span>
  );
}
