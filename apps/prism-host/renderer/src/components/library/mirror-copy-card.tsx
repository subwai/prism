import { ErrorText } from '#components/error-text';
import { PrimaryAddressForm } from '#components/library/primary-address-form';
import { mirrorStatusQuery, queryErrorMessage } from '#owner-queries';
import { useHostChange } from '#use-host-change';
import { Button } from '@prism/design-system';
import type { HostAppAPI } from '@prism/host-ipc';
import { DEFAULT_KEPT_DAYS, describeKeptDays, describeMirrorProgress } from '@prism/shared';
import { useQuery } from '@tanstack/react-query';
import { Copy } from 'lucide-react';

/**
 * How this mirror's copy of the library is doing, and what stopped it if anything did, with a way
 * to let it go on with a change to very many files, which a mirror never makes by itself, and to
 * tell it where its primary is now when it can't reach it.
 */
export function MirrorCopyCard({ api }: { api: HostAppAPI }) {
  const { data: mirror, error: loadError, refetch } = useQuery(mirrorStatusQuery(api));
  const { busy, error: changeError, run } = useHostChange();
  const error = changeError ?? queryErrorMessage(loadError);
  const problem = mirror?.problem ?? null;
  const throughSequence = problem?.approvableThroughSequence ?? null;
  const progress = mirror ? describeMirrorProgress(mirror) : null;

  return (
    <section
      aria-label="Copy of the library"
      className="border-separator bg-fill rounded-card flex flex-col gap-2 border p-3.5"
    >
      <div className="flex items-center gap-2">
        <Copy size={15} className="text-label-secondary" />
        <h2 className="eyebrow">Copy of the Library</h2>
      </div>
      {progress && <p className="text-label text-sm tabular-nums">{progress}</p>}
      {problem && <p className="text-warning text-sm">{problem.message}</p>}
      {throughSequence !== null && (
        <div className="flex items-center justify-between gap-3">
          <p className="text-label-secondary text-sm">
            The mirror keeps the files it replaces or deletes for{' '}
            {describeKeptDays(mirror?.keptDays ?? DEFAULT_KEPT_DAYS)}.
          </p>
          <Button
            disabled={busy}
            onClick={() => {
              run(async () => {
                await api.approveMassChange(throughSequence);
                await refetch();
              }).catch(() => null);
            }}
          >
            Allow This Change
          </Button>
        </div>
      )}
      {problem?.isPrimaryUnreachable && <PrimaryAddressForm api={api} onChanged={refetch} />}
      {error && <ErrorText>{error}</ErrorText>}
    </section>
  );
}
