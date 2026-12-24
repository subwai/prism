import { ErrorText } from '#components/error-text';
import { ClearThumbnailsDialog } from '#components/library/clear-thumbnails-dialog';
import { ToggleRow } from '#components/toggle-row';
import { formatStoredThumbnails } from '#format';
import { useHostChange } from '#use-host-change';
import { Button } from '@prism/design-system';
import type { HostAppAPI, HostControlStatus } from '@prism/host-ipc';
import { Images } from 'lucide-react';
import { useState } from 'react';

interface ThumbnailsCardProps {
  api: HostAppAPI;
  status: HostControlStatus;
}

/** Whether the host makes every thumbnail ahead of time, and a way to clear the stored ones. */
export function ThumbnailsCard({ api, status }: ThumbnailsCardProps) {
  const { busy, clearError, error, run } = useHostChange();
  const [isConfirmingClear, setIsConfirmingClear] = useState(false);
  const { settings, storedThumbnails } = status;

  const clearThumbnails = async (): Promise<void> => {
    if (await run(() => api.clearThumbnails())) {
      setIsConfirmingClear(false);
    }
  };

  return (
    <section className="border-separator bg-fill rounded-card flex flex-col gap-2 border p-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Images size={15} className="text-label-secondary" />
          <h2 className="eyebrow">Thumbnails</h2>
        </div>
        <Button
          disabled={busy || !storedThumbnails || storedThumbnails.count === 0}
          onClick={() => {
            clearError();
            setIsConfirmingClear(true);
          }}
        >
          Clear Thumbnails…
        </Button>
      </div>
      <p className="text-label text-sm tabular-nums">{formatStoredThumbnails(storedThumbnails)}</p>
      <ToggleRow
        label="Make all thumbnails in the background"
        description="When off, the host makes a thumbnail the first time someone views the photo."
        checked={settings.makeAllThumbnails}
        disabled={busy}
        onChange={(checked) => {
          run(() => api.updateSettings({ makeAllThumbnails: checked })).catch(() => null);
        }}
      />
      {error && !isConfirmingClear && <ErrorText>{error}</ErrorText>}
      {isConfirmingClear && (
        <ClearThumbnailsDialog
          busy={busy}
          error={error}
          makesAllThumbnails={settings.makeAllThumbnails}
          onCancel={() => {
            clearError();
            setIsConfirmingClear(false);
          }}
          onConfirm={() => {
            clearThumbnails().catch(() => null);
          }}
        />
      )}
    </section>
  );
}
