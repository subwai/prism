import { TVChoices } from '#components/frame-tv/tv-choices';
import { ErrorNotice } from '#components/hosts/error-notice';
import { INTERVAL_OPTIONS, intervalOf } from '#data/frame-tv/intervals';
import { Button, DialogFooter, Select, Spinner, TextField } from '@prism/design-system';
import { type FrameTVPlace, mainProcessErrorMessage, type ViewSpec } from '@prism/shared';
import { type FormEvent, Suspense, useMemo, useState } from 'react';

/** Finds the TVs on the network; none if it can't look, as an address can still be typed. */
function findTVs(): Promise<FrameTVPlace[]> {
  return globalThis.app.frameTV.find().catch(() => []);
}

/** Chooses a TV and how often its photo changes, and starts showing the view's photos on it. */
export function SlideshowForm({
  folderName,
  lastTV,
  spec,
  onClose,
}: {
  folderName: string;
  /** The TV used last, chosen to begin with. */
  lastTV: FrameTVPlace | null;
  spec: ViewSpec;
  onClose: () => void;
}) {
  const finding = useMemo(() => findTVs(), []);
  const [tv, setTV] = useState<FrameTVPlace>(lastTV ?? { address: '', name: '' });
  const [interval, setInterval] = useState('15');
  const [isStarting, setIsStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function start(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setIsStarting(true);
    try {
      const result = await globalThis.app.frameTV.start({
        folderName,
        intervalMinutes: intervalOf(interval),
        spec,
        tv,
      });
      if (result.kind === 'failed') {
        setError(result.error);
      }
    } catch (error_) {
      setError(mainProcessErrorMessage(error_));
    } finally {
      setIsStarting(false);
    }
  }

  return (
    <form className="contents" onSubmit={start} noValidate>
      <p className="text-label-secondary text-sm">
        Shows the photos of “{folderName}”{spec.recursive && ' and its subfolders'}, as filtered
        now, in random order while the TV is in art mode. Works with Samsung Frame TVs from 2021 on.
      </p>
      <Suspense
        fallback={
          <p role="status" className="text-label-secondary flex items-center gap-2 text-sm">
            <Spinner />
            Looking for TVs…
          </p>
        }
      >
        <TVChoices finding={finding} chosen={tv.address} onChoose={setTV} />
      </Suspense>
      <TextField
        label="TV’s IP address"
        value={tv.address}
        onChange={(address) => setTV({ address: address.trim(), name: address.trim() })}
        placeholder="192.168.1.20"
        hint="Under Network Status in the TV’s settings."
        disabled={isStarting}
      />
      <Select
        label="How often the photo changes"
        value={interval}
        options={INTERVAL_OPTIONS}
        onChange={setInterval}
        disabled={isStarting}
      />
      {isStarting && (
        <p role="status" className="text-label-secondary text-sm">
          If the TV asks, choose Allow with its remote.
        </p>
      )}
      {error && <ErrorNotice>{error}</ErrorNotice>}
      <DialogFooter>
        <Button onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={isStarting || tv.address === ''}>
          {isStarting && <Spinner />}
          {isStarting ? 'Connecting…' : 'Show photos'}
        </Button>
      </DialogFooter>
    </form>
  );
}
