import { cn } from '@prism/design-system';
import { type CSSProperties, type ReactNode, useState } from 'react';

/**
 * A photo's or video's thumbnail, scaled up to where the original shows: it stands in while the
 * original loads, and stays, with `children` over it, if the original cannot be shown. Without
 * a thumbnail, or once it fails to load, such as a cached one since removed, `fallback` shows
 * instead.
 */
export function PreviewImage({
  src,
  fallback,
  children,
}: {
  src: string | null | undefined;
  fallback: ReactNode;
  children?: ReactNode;
}) {
  // The image's width over its height, once it has loaded.
  const [ratio, setRatio] = useState<number>();
  // A source that failed to load. Kept by value, so a thumbnail that arrives later still shows.
  const [brokenSrc, setBrokenSrc] = useState<string>();
  if (!src || src === brokenSrc) {
    return fallback;
  }
  return (
    <>
      <span className="group-fullscreen:p-0 @container-size absolute inset-0 flex items-center justify-center p-5">
        <img
          ref={(node) => {
            // An image the browser already decoded has its size before its load event.
            if (node?.complete && node.naturalWidth > 0) {
              setRatio(node.naturalWidth / node.naturalHeight);
            }
          }}
          src={src}
          alt=""
          // Sized to the picture once its shape is known, so it casts the photo's shadow.
          style={{ '--ratio': ratio } as CSSProperties}
          className={cn('contain-media shadow-photo', !ratio && 'invisible')}
          draggable={false}
          onLoad={(event) =>
            setRatio(event.currentTarget.naturalWidth / event.currentTarget.naturalHeight)
          }
          onError={() => setBrokenSrc(src)}
        />
      </span>
      {children}
    </>
  );
}
