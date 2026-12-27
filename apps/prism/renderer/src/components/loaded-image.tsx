import { cn } from '@prism/design-system';
import { type ReactNode, useState } from 'react';

/**
 * When an image showed: not yet, on its tile's first frame, or later. Only a late one fades in,
 * so tiles scrolled back on screen, whose images the browser still holds, don't blink.
 */
type ImageArrival = 'waiting' | 'at-once' | 'late';

/**
 * An image that shows once it has loaded, and `placeholder` until then. A cached thumbnail is
 * found through the library worker, which on a network share can take a while, so the tile
 * keeps its icon meanwhile rather than standing empty, and an image that fails never shows as
 * broken before the tile turns to something else. One the browser decoded already shows on its
 * first frame, and a new `src` keeps the last image up until it loads, as the browser does.
 */
export function LoadedImage({
  src,
  placeholder = null,
  fade = true,
  onLoad,
  onError,
}: {
  src: string;
  placeholder?: ReactNode;
  /** Whether a late arrival fades in; skipped when swapping in a replacement for a shown image. */
  fade?: boolean;
  onLoad?: () => void;
  onError?: () => void;
}) {
  const [arrival, setArrival] = useState<ImageArrival>('waiting');
  return (
    <>
      <img
        ref={(node) => {
          if (node?.complete && node.naturalWidth > 0) {
            setArrival((current) => (current === 'waiting' ? 'at-once' : current));
            onLoad?.();
          }
        }}
        src={src}
        alt=""
        draggable={false}
        // An attribute rather than a class, so the caption can tell when its tile has a picture.
        hidden={arrival === 'waiting'}
        className={cn(
          'block size-full object-cover',
          // Opacity only, which the GPU animates without layout or repaint, so a screenful of
          // tiles fading in at once costs the scroll nothing.
          fade && arrival === 'late' && 'animate-fade-in',
        )}
        onLoad={() => {
          setArrival((current) => (current === 'waiting' ? 'late' : current));
          onLoad?.();
        }}
        onError={() => {
          setArrival('waiting');
          onError?.();
        }}
      />
      {arrival === 'waiting' && placeholder}
    </>
  );
}
