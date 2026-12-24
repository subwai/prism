import { useSavedHosts } from '#data/hosts/host-stores';
import { Button, Spinner } from '@prism/design-system';
import { mainProcessErrorMessage } from '@prism/shared';
import { Power } from 'lucide-react';
import { useState } from 'react';

type WakeState =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'sent' }
  | { kind: 'error'; message: string };

/**
 * Button that sends a Wake-on-LAN Magic Packet to `hostId` and shows brief inline feedback.
 */
export function WakeHostControl({
  centered = false,
  hostId,
}: {
  centered?: boolean;
  hostId: string;
}) {
  const [state, setState] = useState<WakeState>({ kind: 'idle' });
  const sending = state.kind === 'sending';

  async function handleWake(): Promise<void> {
    setState({ kind: 'sending' });
    try {
      const result = await globalThis.app.hosts.wake(hostId);
      switch (result.kind) {
        case 'sent': {
          setState({ kind: 'sent' });
          break;
        }
        case 'unavailable': {
          setState({ kind: 'error', message: result.reason });
          break;
        }
        case 'failed': {
          setState({ kind: 'error', message: result.error });
          break;
        }
        // No default
      }
    } catch (error) {
      setState({ kind: 'error', message: mainProcessErrorMessage(error) });
    }
  }

  return (
    <div
      className={
        centered ? 'flex flex-col items-center gap-2' : 'flex flex-wrap items-center gap-2.5'
      }
    >
      <Button
        disabled={sending}
        onClick={() => {
          handleWake().catch(() => null);
        }}
      >
        {sending ? <Spinner /> : <Power />}
        Wake Host
      </Button>
      {state.kind === 'sent' && (
        <span role="status" className="text-accent text-xs">
          Wake packet sent…
        </span>
      )}
      {state.kind === 'error' && (
        <span role="alert" className="text-danger text-xs">
          {state.message}
        </span>
      )}
    </div>
  );
}

/** Shows a Wake Host action inside an offline viewer state when the host has a saved LAN MAC. */
export function OfflineHostWakeAction({ hostId }: { hostId: string }) {
  const { hosts } = useSavedHosts();
  const host = hosts.find((candidate) => candidate.hostId === hostId);
  if (!host?.lanMacAddress) {
    return null;
  }
  return <WakeHostControl hostId={hostId} centered />;
}
