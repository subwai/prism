import { MirrorPrimaryAction } from '#components/hosts/mirror-primary-action';
import { formatHostActionError } from '#data/hosts/host-formatting';
import type { MirrorStatusResult } from '#data/hosts/host-requests';
import { useSavedHosts } from '#data/hosts/host-stores';
import { primaryOfLibraryOn } from '#data/hosts/mirror-choices';
import { Button } from '@prism/design-system';
import { describeMirrorProgress, errorMessage, type SavedHost } from '@prism/shared';
import { use, useState } from 'react';

/**
 * How a mirror's copy of the library is doing, and what stopped it if anything did. An owner can
 * let it go on with a change to very many files, which a mirror never makes by itself, and change
 * how it stands to the primary; see `MirrorPrimaryAction`.
 */
export function MirrorSection({
  host,
  mirrorPromise,
  onReload,
}: {
  host: SavedHost;
  mirrorPromise: Promise<MirrorStatusResult>;
  onReload: () => void;
}) {
  const { hostId } = host;
  const isOwner = host.role === 'owner';
  const result = use(mirrorPromise);
  const { hosts } = useSavedHosts();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (result.kind === 'failed') {
    return <p className="text-label-secondary text-sm">{result.error}</p>;
  }
  const { problem } = result.mirror;
  const progress = describeMirrorProgress(result.mirror);
  const throughSequence = problem?.approvableThroughSequence ?? null;
  const primary = primaryOfLibraryOn(hosts, hostId);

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
        <MirrorPrimaryAction
          busy={busy}
          mirror={host}
          primary={primary}
          status={result.mirror}
          onAct={act}
          onReload={onReload}
        />
      )}
      {error && <p className="text-danger text-sm">{error}</p>}
    </section>
  );
}
