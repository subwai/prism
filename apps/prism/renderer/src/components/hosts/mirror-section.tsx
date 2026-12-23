import { formatHostActionError } from '#data/hosts/host-formatting';
import type { MirrorStatusResult } from '#data/hosts/host-requests';
import { Button } from '@prism/design-system';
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
 * let it go on with a change to very many files, which a mirror never makes by itself.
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
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (result.kind === 'failed') {
    return <p className="text-label-secondary text-sm">{result.error}</p>;
  }
  const { problem } = result.mirror;
  const progress = describeProgress(result.mirror);
  const throughSequence = problem?.approvableThroughSequence ?? null;

  async function approve(sequence: number) {
    setBusy(true);
    setError(null);
    try {
      await globalThis.app.hosts.approveMassChange({ hostId, throughSequence: sequence });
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
          <Button disabled={busy} onClick={() => approve(throughSequence)}>
            Allow This Change
          </Button>
        </div>
      )}
      {error && <p className="text-danger text-sm">{error}</p>}
    </section>
  );
}
