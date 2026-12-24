import { ConfirmedHostAction } from '#components/hosts/confirmed-host-action';
import type { MirrorStatus, SavedHost } from '@prism/shared';
import { ShieldAlert } from 'lucide-react';

/**
 * An owner's button to make `mirror` the library's primary because the old one is gone. What the
 * mirror never got is then lost with it, so the dialog says what that is as far as anyone knows,
 * and the owner types the old primary's name to confirm.
 */
export function PromoteMirrorButton({
  mirror,
  primary,
  status,
  onDone,
}: {
  mirror: SavedHost;
  primary: SavedHost;
  status: MirrorStatus;
  onDone: () => void;
}) {
  const [from, to] = [primary.displayName, mirror.displayName];
  return (
    <ConfirmedHostAction
      action={() =>
        globalThis.app.hosts.promoteMirror({
          hostId: mirror.hostId,
          primaryHostId: primary.hostId,
        })
      }
      icon={ShieldAlert}
      label="Replace Primary"
      title={`Make “${to}” the primary in place of “${from}”?`}
      typeToConfirm={from}
      onDone={onDone}
    >
      <p>
        Only do this if {from} is broken or lost. If it’s just turned off, turn it on instead, and
        nothing is lost.
      </p>
      <MissingFromMirror from={from} status={status} to={to} />
      <p className="text-label-secondary">
        If {from} comes back, it stops taking edits, and its files stay where they are. Copy what’s
        missing from it before you make it a mirror.
      </p>
    </ConfirmedHostAction>
  );
}

/** What the mirror lacks: the files it knows of, and since when it can't know. */
function MissingFromMirror({
  from,
  status,
  to,
}: {
  from: string;
  status: MirrorStatus;
  to: string;
}) {
  const { caughtUpAtMs, firstMissingFiles, hasCompared, missingFiles } = status;
  const unnamedFiles = missingFiles - firstMissingFiles.length;
  return (
    <>
      <p>
        {caughtUpAtMs === null
          ? `${to} never got every change from ${from}.`
          : `${to} last had every change from ${from} on ${formatDateAndTime(caughtUpAtMs)}. Anything changed since then is missing.`}
        {!hasCompared && ' It was still finding out which files it lacks.'}
      </p>
      {missingFiles > 0 && (
        <div>
          <p>{describeMissingFiles(missingFiles)}</p>
          <ul className="text-label-secondary text-sm">
            {firstMissingFiles.map((path) => (
              <li key={path} className="truncate">
                {path}
              </li>
            ))}
            {unnamedFiles > 0 && <li>and {unnamedFiles.toLocaleString()} more</li>}
          </ul>
        </div>
      )}
    </>
  );
}

function describeMissingFiles(count: number): string {
  return count === 1
    ? '1 file was never copied:'
    : `${count.toLocaleString()} files were never copied:`;
}

function formatDateAndTime(timeMs: number): string {
  return new Date(timeMs).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
