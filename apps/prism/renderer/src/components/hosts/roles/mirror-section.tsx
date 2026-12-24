import { KeptFilesButton } from '#components/hosts/roles/kept-files-button';
import { MirrorPrimaryAction } from '#components/hosts/roles/mirror-primary-action';
import type { HostAnswer } from '#data/hosts/host-requests';
import { useSavedHosts } from '#data/hosts/host-stores';
import { primaryOfLibraryOn } from '#data/hosts/mirror-choices';
import { useHostChange } from '#data/hosts/use-host-change';
import { Button } from '@prism/design-system';
import {
  describeKeptDays,
  describeMirrorProgress,
  type MirrorStatus,
  type SavedHost,
} from '@prism/shared';
import { use } from 'react';

/**
 * How a mirror's copy of the library is doing, and what stopped it if anything did. An owner can
 * let it go on with a change to very many files, which a mirror never makes by itself, choose how
 * long it keeps old files, and change how it stands to the primary; see `MirrorPrimaryAction`.
 */
export function MirrorSection({
  host,
  mirrorPromise,
  onReload,
}: {
  host: SavedHost;
  mirrorPromise: Promise<HostAnswer<MirrorStatus>>;
  onReload: () => void;
}) {
  const { hostId } = host;
  const isOwner = host.role === 'owner';
  const result = use(mirrorPromise);
  const { hosts } = useSavedHosts();
  const { busy, error, run } = useHostChange();
  if (result.kind === 'failed') {
    return <p className="text-label-secondary text-sm">{result.error}</p>;
  }
  const { keptDays, problem } = result.value;
  const progress = describeMirrorProgress(result.value);
  const throughSequence = problem?.approvableThroughSequence ?? null;
  const primary = primaryOfLibraryOn(hosts, hostId);

  async function act(action: () => Promise<void>) {
    if (await run(action)) {
      onReload();
    }
  }

  return (
    <section aria-label="Copy of the library" className="flex flex-col gap-3">
      <h4 className="font-semibold">Copy of the library</h4>
      {progress && <p className="text-label-secondary text-sm">{progress}</p>}
      {problem && <p className="text-sm">{problem.message}</p>}
      {isOwner && throughSequence !== null && (
        <div className="flex justify-end">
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
      <div className="flex items-center justify-between gap-4">
        <p className="text-label-secondary text-sm">
          The mirror keeps the files it replaces or deletes for {describeKeptDays(keptDays)}.
        </p>
        {isOwner && <KeptFilesButton keptDays={keptDays} mirror={host} onDone={onReload} />}
      </div>
      {isOwner && primary && (
        <MirrorPrimaryAction
          busy={busy}
          mirror={host}
          primary={primary}
          status={result.value}
          onAct={act}
          onReload={onReload}
        />
      )}
      {error && <p className="text-danger text-sm">{error}</p>}
    </section>
  );
}
