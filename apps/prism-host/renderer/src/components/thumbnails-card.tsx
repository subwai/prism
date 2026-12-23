import { ClearThumbnailsDialog } from '#components/clear-thumbnails-dialog';
import { ToggleRow } from '#components/toggle-row';
import { formatStoredThumbnails } from '#format';
import { Button } from '@prism/design-system';
import type { HostAppAPI, HostControlStatus } from '@prism/host-ipc';
import { mainProcessErrorMessage } from '@prism/shared';
import { Images } from 'lucide-react';
import { useState } from 'react';

interface ThumbnailsCardProps {
  api: HostAppAPI;
  status: HostControlStatus;
}

/** Whether the host makes every thumbnail ahead of time, and a way to clear the stored ones. */
export function ThumbnailsCard({ api, status }: ThumbnailsCardProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isConfirmingClear, setIsConfirmingClear] = useState(false);
  const { settings, storedThumbnails } = status;

  /** Runs one change on the host, and shows why if it fails. Answers whether it worked. */
  const changeHost = async (change: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await change();
      return true;
    } catch (changeError) {
      setError(mainProcessErrorMessage(changeError));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const clearThumbnails = async (): Promise<void> => {
    if (await changeHost(() => api.clearThumbnails())) {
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
            setError(null);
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
          changeHost(() => api.updateSettings({ makeAllThumbnails: checked })).catch(() => null);
        }}
      />
      {error && !isConfirmingClear && (
        <p role="alert" className="rounded-field bg-danger-fill text-danger px-2.5 py-1.5 text-sm">
          {error}
        </p>
      )}
      {isConfirmingClear && (
        <ClearThumbnailsDialog
          busy={busy}
          error={error}
          makesAllThumbnails={settings.makeAllThumbnails}
          onCancel={() => {
            setError(null);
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
