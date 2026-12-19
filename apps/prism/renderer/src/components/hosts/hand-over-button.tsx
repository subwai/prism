import { formatHostActionError } from '#data/hosts/host-formatting';
import { Button } from '@prism/design-system';
import { errorMessage, type HandOverDirection } from '@prism/shared';
import { DatabaseZap } from 'lucide-react';
import { useState } from 'react';

/** What the button says for each way a catalog goes. */
const BUTTON_LABELS: Record<HandOverDirection, string> = {
  'from-host': 'Hand Over to Share…',
  'to-host': 'Hand Over to Host…',
};

/** Starts a hand-over in `direction`; main asks which share folder holds the library. */
function startHandOver(hostId: string, direction: HandOverDirection) {
  const { handOver } = globalThis.app;
  return direction === 'to-host' ? handOver.startToHost(hostId) : handOver.startFromHost(hostId);
}

/**
 * An owner's button to hand a library's catalog between the host and this Mac's catalog of the
 * share it is on, either way, so neither reads every photo again. Main asks which share folder
 * holds the library, and the activity panel shows how the hand-over goes.
 */
export function HandOverButton(props: { hostId: string; direction: HandOverDirection }) {
  const [message, setMessage] = useState<string | null>(null);

  async function handOver() {
    setMessage(null);
    try {
      const started = await startHandOver(props.hostId, props.direction);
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
        case 'no-host-catalog': {
          setMessage('This Mac has no copy of the host’s catalog yet. Open its library first.');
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
        {BUTTON_LABELS[props.direction]}
      </Button>
      {message && (
        <span role="status" className="text-label-secondary text-sm">
          {message}
        </span>
      )}
    </span>
  );
}
