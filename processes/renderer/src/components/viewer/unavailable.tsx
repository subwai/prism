import { PreviewImage } from '#components/viewer/preview-image';
import { useShareOffline } from '#data/activity/activity-store';
import { Banner, EmptyState } from '@prism/design-system';
import { CloudOff, TriangleAlert } from 'lucide-react';

/**
 * Why the original cannot be shown, over its `preview` (a thumbnail URL) when there is one, so
 * the picture stays where it was while loading; without one, the reason fills the viewer. It
 * counts as shown once it is on screen. While the share is offline, that is why, whatever the
 * original: the worker does not look for one then.
 */
export function Unavailable({
  preview,
  title,
  description,
  onShown,
}: {
  preview?: string | null;
  title: string;
  description: string;
  onShown?: () => void;
}) {
  const offline = useShareOffline();
  const reason = offline
    ? {
        description:
          'This original is on a share Prism can’t reach. It shows once the share is back.',
        title: 'The share is offline',
      }
    : { description, title };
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
          />
        }
      >
        {/* In the bottom corner, out of the way of the viewer's toolbar at the top and of
            what the photo is about, which is usually near its middle. Only the title shows, so
            the pill covers little of the picture; the explanation opens out while the pointer
            is over it, and screen readers always read it. */}
        <div className="group pointer-events-none absolute inset-x-5 bottom-5 flex justify-end *:pointer-events-auto *:max-w-md">
          <Banner placement="floating" icon={offline ? <CloudOff /> : <TriangleAlert />}>
            <strong className="font-medium">{reason.title}</strong>
            <span className="text-label-secondary sr-only group-hover:not-sr-only">
              {' '}
              {reason.description}
            </span>
          </Banner>
        </div>
      </PreviewImage>
    </div>
  );
}
