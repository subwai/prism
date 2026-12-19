import { OfflineHostWakeAction } from '#components/hosts/wake-host-button';
import { PreviewImage } from '#components/viewer/preview-image';
import { useShareOffline } from '#data/activity/activity-store';
import { isHostLibrary } from '#data/hosts/host-media-urls';
import { useLibrary } from '#hooks/use-library';
import { Banner, EmptyState } from '@prism/design-system';
import { CloudOff, TriangleAlert } from 'lucide-react';

/**
 * Why the original cannot be shown, over its `preview` (a thumbnail URL) when there is one, so
 * the picture stays where it was while loading; without one, the reason fills the viewer. Over
 * a preview, a small pill says "Preview" and the `shortTitle`, so the full reason doesn't cover
 * the picture; screen readers read the full reason there too. It
 * counts as shown once it is on screen. While the share or host is offline, that is why, whatever
 * the original: the worker does not look for one then.
 */
function offlineReason(isHost: boolean) {
  if (isHost) {
    return {
      description:
        'This original is on a Prism Host that Prism can’t reach. It shows once the host is back.',
      shortTitle: 'Host offline',
      title: 'Prism Host is offline',
    };
  }
  return {
    description: 'This original is on a share Prism can’t reach. It shows once the share is back.',
    shortTitle: 'Share offline',
    title: 'The share is offline',
  };
}

export function Unavailable({
  preview,
  title,
  shortTitle,
  description,
  onShown,
}: {
  preview?: string | null;
  title: string;
  /** The reason in two or three words, for the pill over a preview, such as "Can’t open this photo". */
  shortTitle: string;
  description: string;
  onShown?: () => void;
}) {
  const { root } = useLibrary();
  const isHost = isHostLibrary(root);
  const offline = useShareOffline();
  const reason = offline ? offlineReason(isHost) : { description, shortTitle, title };
  const offlineHostId = offline && root.source?.kind === 'host' ? root.source.hostId : null;
  return (
    <div
      ref={(node) => {
        if (node) {
          onShown?.();
        }
      }}
      className="contents"
    >
      <PreviewImage
        src={preview}
        fallback={
          <EmptyState
            className="absolute inset-0"
            title={reason.title}
            description={reason.description}
            action={offlineHostId ? <OfflineHostWakeAction hostId={offlineHostId} /> : undefined}
          />
        }
      >
        {/* In the bottom corner, out of the way of the viewer's toolbar at the top and of
            what the photo is about, which is usually near its middle. The pill stays one short
            line that never changes size under the pointer. */}
        <div className="pointer-events-none absolute inset-x-5 bottom-5 flex justify-end">
          <Banner placement="floating" icon={offline ? <CloudOff /> : <TriangleAlert />}>
            <span aria-hidden>
              <strong className="font-medium">Preview</strong>
              <span className="text-label-secondary"> · {reason.shortTitle}</span>
            </span>
            <span className="sr-only">
              {reason.title}. {reason.description}
            </span>
          </Banner>
        </div>
      </PreviewImage>
    </div>
  );
}
