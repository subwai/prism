import { ConfirmedHostAction } from '#components/hosts/confirmed-host-action';
import type { SavedHost } from '@prism/shared';
import { Copy } from 'lucide-react';

/**
 * An owner's button to make the library's old primary a mirror of the new one, in the folder it
 * has. Its files are then made to match the new primary's, so the owner types its name to confirm.
 */
export function BecomeMirrorButton({
  oldPrimary,
  primary,
  onDone,
}: {
  oldPrimary: SavedHost;
  primary: SavedHost;
  onDone: () => void;
}) {
  const [old, current] = [oldPrimary.displayName, primary.displayName];
  return (
    <ConfirmedHostAction
      action={() =>
        globalThis.app.hosts.followPrimary({
          hostId: oldPrimary.hostId,
          primaryHostId: primary.hostId,
        })
      }
      icon={Copy}
      label="Become Mirror"
      title={`Make “${old}” a mirror of “${current}”?`}
      typeToConfirm={old}
      onDone={onDone}
    >
      <p>
        The library’s folder on {old} will be made to match {current}, and will follow every change
        from then on. Files that match stay as they are.
      </p>
      <p>
        Files that {current} doesn’t have are taken out of the folder, kept for a while, and then
        deleted. Library Hosts shows for how long once {old} is a mirror, and lets you change it.
        That includes what was in Prism’s Trash before {current} got its copy. If there are more
        than 500, the mirror stops and asks first.
      </p>
    </ConfirmedHostAction>
  );
}
