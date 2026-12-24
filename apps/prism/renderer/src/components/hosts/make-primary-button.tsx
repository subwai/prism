import { ConfirmedHostAction } from '#components/hosts/confirmed-host-action';
import { PenLine } from 'lucide-react';

/**
 * An owner's button to make a host its library's primary, while the library has none: from then on
 * the host writes the edits and added photos of every paired Mac into the library.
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
  return (
    <ConfirmedHostAction
      action={() => globalThis.app.hosts.makePrimary(hostId)}
      icon={PenLine}
      label="Make Primary"
      title={`Make “${hostName}” the library’s primary?`}
      onDone={onDone}
    >
      <p>
        This host will start writing edits into the library: ratings, renames, moves to Prism’s
        Trash and added photos from every paired Mac that can edit. It will be the only host that
        writes into the library.
      </p>
      <p className="text-label-secondary">
        Open the library again on this Mac to start editing it.
      </p>
    </ConfirmedHostAction>
  );
}
