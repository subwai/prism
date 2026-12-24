import { ConfirmedHostAction } from '#components/hosts/confirmed-host-action';
import type { SavedHost } from '@prism/shared';
import { ArrowRightLeft } from 'lucide-react';

/**
 * An owner's button to move the library's primary to `mirror`, which has a copy of every file: from
 * then on the mirror takes the edits, and the old primary only shows what it has.
 */
export function MovePrimaryButton({
  mirror,
  primary,
  onDone,
}: {
  mirror: SavedHost;
  primary: SavedHost;
  onDone: () => void;
}) {
  const [from, to] = [primary.displayName, mirror.displayName];
  return (
    <ConfirmedHostAction
      action={() =>
        globalThis.app.hosts.movePrimary({
          hostId: mirror.hostId,
          primaryHostId: primary.hostId,
        })
      }
      icon={ArrowRightLeft}
      label="Move Primary Here"
      title={`Move the library’s primary to “${to}”?`}
      onDone={onDone}
    >
      <p>
        {to} will write every edit and added photo into its own copy of the library. {from} stops
        taking edits. Its files stay where they are, but no longer change, and nothing you change in
        its folder reaches {to}.
      </p>
      <p className="text-label-secondary">
        To go on editing, open the library from {to}, on this Mac and on others. Pair the others
        with {to} first, and let them send the edits still waiting on them to {from}.
      </p>
    </ConfirmedHostAction>
  );
}
