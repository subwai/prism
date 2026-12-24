import { intervalLabel } from '#data/frame-tv/intervals';
import { Button, DialogFooter } from '@prism/design-system';
import type { FrameTVStatus } from '@prism/shared';

/** What the TV is showing, and a way to stop. */
export function SlideshowStatus({
  status,
  onClose,
}: {
  status: Extract<FrameTVStatus, { kind: 'on' }>;
  onClose: () => void;
}) {
  const { folderName, intervalMinutes, problem, shownPhoto, tv } = status;
  return (
    <>
      <p>
        {tv.name} shows photos from “{folderName}”, a new one every {intervalLabel(intervalMinutes)}
        , while Prism is open.
      </p>
      <p role="status" className="text-label-secondary text-sm wrap-anywhere">
        {problem ?? (shownPhoto ? `Now showing ${shownPhoto}` : 'Sending the next photo…')}
      </p>
      <DialogFooter>
        <Button onClick={() => globalThis.app.frameTV.stop().catch(() => null)}>Stop</Button>
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      </DialogFooter>
    </>
  );
}
