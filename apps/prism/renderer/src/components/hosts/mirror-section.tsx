import { formatHostActionError } from '#data/hosts/host-formatting';
import type { MirrorStatusResult } from '#data/hosts/host-requests';
import { useSavedHosts } from '#data/hosts/host-stores';
import { primaryOfMirror } from '#data/hosts/mirror-choices';
import { Button, Spinner } from '@prism/design-system';
import { errorMessage, type MirrorStatus } from '@prism/shared';
import { use, useState } from 'react';

/** How far the copy is, in a sentence, or `null` when only the problem is worth saying. */
function describeProgress({ hasCompared, missingFiles, problem }: MirrorStatus): string | null {
  if (!hasCompared) {
    return problem ? null : 'Finding out which files to copy from the primary…';
  }
  if (missingFiles === 0) {
    return problem ? null : 'Every file is copied.';
  }
  const noun = missingFiles === 1 ? 'file' : 'files';
  return `${missingFiles.toLocaleString()} ${noun} still to copy.`;
}

/**
 * How a mirror's copy of the library is doing, and what stopped it if anything did. An owner can
 * let it go on with a change to very many files, which a mirror never makes by itself, and tell it
 * where its primary is now when it can't reach it.
 */
export function MirrorSection({
  hostId,
  isOwner,
  mirrorPromise,
  onReload,
}: {
  hostId: string;
  isOwner: boolean;
  mirrorPromise: Promise<MirrorStatusResult>;
  onReload: () => void;
}) {
  const result = use(mirrorPromise);
  const { hosts } = useSavedHosts();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (result.kind === 'failed') {
    return <p className="text-label-secondary text-sm">{result.error}</p>;
  }
  const { problem } = result.mirror;
  const progress = describeProgress(result.mirror);
  const throughSequence = problem?.approvableThroughSequence ?? null;
  const primary = problem?.isPrimaryUnreachable ? primaryOfMirror(hosts, hostId) : null;

  async function act(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      onReload();
    } catch (error_) {
      setError(formatHostActionError(errorMessage(error_)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Copy of the library" className="flex flex-col gap-3">
      <h4 className="font-semibold">Copy of the library</h4>
      {progress && <p className="text-label-secondary text-sm">{progress}</p>}
      {problem && <p className="text-sm">{problem.message}</p>}
      {isOwner && throughSequence !== null && (
        <div className="flex items-center justify-between gap-4">
          <span className="text-label-secondary text-sm">
            The mirror keeps the files it replaces or deletes for 30 days.
          </span>
          <Button
            disabled={busy}
            onClick={() =>
              act(() => globalThis.app.hosts.approveMassChange({ hostId, throughSequence }))
            }
          >
            Allow This Change
          </Button>
        </div>
      )}
      {isOwner && primary && (
        <div className="flex items-center justify-between gap-4">
          <span className="text-label-secondary text-sm">
            If the address of {primary.displayName} has changed, this Mac can tell the mirror the
            new one.
          </span>
          <Button
            disabled={busy}
            onClick={() =>
              act(() =>
                globalThis.app.hosts.updatePrimaryAddress({
                  hostId,
                  primaryHostId: primary.hostId,
                }),
              )
            }
          >
            {busy && <Spinner />}
            Update Address
          </Button>
        </div>
      )}
      {error && <p className="text-danger text-sm">{error}</p>}
    </section>
  );
}
