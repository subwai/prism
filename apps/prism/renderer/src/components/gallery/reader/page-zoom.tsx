import { animateSnapBack, SNAP_BACK_MS } from '#components/gallery/reader/snap-back';
import { Unavailable } from '#components/viewer/unavailable';
import { isHostLibrary } from '#data/hosts/host-media-urls';
import { useCachedThumbnail, useLibrary, useThumbnailResult } from '#hooks/use-library';
import { cn } from '@prism/design-system';
import type { PhotoEntry } from '@prism/shared';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import {
  type ReactZoomPanPinchContentRef,
  TransformComponent,
  TransformWrapper,
  useTransformContext,
} from 'react-zoom-pan-pinch';

/** Matches the single-photo viewer so large photos can zoom well past actual size. */
const MAX_ZOOM = 20;

/** Minimum zoom when explicitly zooming in on a photo already near or smaller than the window. */
const MIN_ZOOM_IN = 2;

/** Which reader page to zoom into, and where the gesture started. */
export interface ZoomRequest {
  /** Monotonic identifier so a new zoom replaces any closing animation cleanly. */
  id: number;
  /** Index of the zoomed page in the reader's view. */
  index: number;
  entry: PhotoEntry;
  /** Pointer position to anchor zoom around, or undefined to zoom around the centre. */
  point?: { clientX: number; clientY: number };
  /** Initial scale from a pinch gesture; undefined zooms to actual size (at least 2×). */
  scale?: number;
}

/**
 * The zoomed `<img>` inside `TransformWrapper`. Applies the requested initial zoom once both the
 * zoom controls and the photo's layout size are ready, then hands control to pinch and drag.
 */
function ZoomedPageImage({
  src,
  alt,
  request,
  onApplied,
}: {
  src: string;
  alt: string;
  request: ZoomRequest;
  onApplied: () => void;
}) {
  const zoom = useTransformContext();
  const applied = useRef(false);
  const controlsRef = useRef<ReactZoomPanPinchContentRef | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);

  const applyInitialZoom = useCallback(() => {
    const controls = controlsRef.current;
    const image = imageRef.current;
    if (applied.current || !controls || !image || !image.offsetWidth || !image.naturalWidth) {
      return;
    }
    applied.current = true;
    onApplied();
    const target =
      request.scale === undefined
        ? Math.min(Math.max(image.naturalWidth / image.offsetWidth, MIN_ZOOM_IN), MAX_ZOOM)
        : Math.min(Math.max(request.scale, 1.05), MAX_ZOOM);
    if (request.point) {
      controls
        .zoomToPoint(target, request.point.clientX, request.point.clientY, 0)
        .catch(() => null);
    } else {
      controls.centerView(target, 0);
    }
  }, [onApplied, request.point, request.scale]);

  return (
    <TransformComponent wrapperClass="size-full! @container-size">
      <img
        ref={(node) => {
          imageRef.current = node;
          if (!node) {
            return;
          }
          const stop = zoom.onInit((controls) => {
            controlsRef.current = controls;
            applyInitialZoom();
          });
          if (node.complete && node.naturalWidth > 0) {
            applyInitialZoom();
          }
          return () => {
            stop();
            imageRef.current = null;
          };
        }}
        src={src}
        alt={alt}
        draggable={false}
        className="block max-h-[100cqh] max-w-[100cqw]"
        onLoad={applyInitialZoom}
      />
    </TransformComponent>
  );
}

/**
 * Full-viewport zoom layer for one reader page. Dragging pans and pinching or ⌘-scrolling adjusts
 * zoom; any regular scroll, page turn, Escape, or pinching back out to 1× animates smoothly back
 * into the reader. For Prism Host photos, starts from the cached preview and upgrades to the full
 * original.
 */
export function PageZoom({
  request,
  closing,
  getTargetImage,
  onClose,
  onClosed,
  onScrollClose,
  onFullScreen,
  onContextMenu,
}: {
  request: ZoomRequest;
  /** Non-null while snapping back; `fadePhoto` dissolves the photo as the reader scrolls away. */
  closing: { fadePhoto: boolean } | null;
  /** Finds the underlying page image in the reader to glide back onto. */
  getTargetImage: () => HTMLImageElement | null;
  onClose: () => void;
  /** Called once the snap-back animation finishes so the overlay can unmount. */
  onClosed: () => void;
  /** Called on a regular wheel or trackpad scroll so the reader snaps back and scrolls too. */
  onScrollClose: (event: WheelEvent) => void;
  onFullScreen: () => void;
  onContextMenu: (event: React.MouseEvent) => void;
}) {
  const { entry } = request;
  const library = useLibrary();
  const isHostPhoto = isHostLibrary(library.root) && entry.kind === 'image';
  const markOnScreen = () => library.markEntryOnScreen(entry.id);
  const preview = useQuery({
    ...library.media.previewQuery(library.root.session, entry),
    enabled: isHostPhoto,
  });
  // Zoomed in, always fetch the full original so details stay sharp on Prism Host libraries too.
  const original = useQuery({
    ...library.originalQuery(entry),
    enabled: true,
  });
  const cached = useCachedThumbnail(entry);
  const thumbnail = useThumbnailResult(entry.id);
  const fallback = thumbnail?.status === 'ready' ? thumbnail.url : cached;
  const mediaUrl = isHostPhoto
    ? (original.data ?? (preview.data === null ? original.data : preview.data))
    : original.data;
  const src = mediaUrl ?? fallback;

  const zoomRef = useRef<ReactZoomPanPinchContentRef>(null);
  const applied = useRef(false);
  const markApplied = useCallback(() => {
    applied.current = true;
  }, []);

  const latest = useRef({ closing, getTargetImage, onClose, onClosed, onScrollClose });
  useLayoutEffect(() => {
    latest.current = { closing, getTargetImage, onClose, onClosed, onScrollClose };
  });

  useEffect(() => {
    if (!closing) {
      return;
    }
    let finished = false;
    const done = () => {
      if (!finished) {
        finished = true;
        latest.current.onClosed();
      }
    };
    const controls = zoomRef.current;
    const fallbackTimer = setTimeout(done, controls ? SNAP_BACK_MS + 50 : SNAP_BACK_MS);
    if (controls) {
      animateSnapBack(controls, latest.current.getTargetImage(), SNAP_BACK_MS)
        .then(done)
        .catch(done);
    }
    return () => {
      finished = true;
      clearTimeout(fallbackTimer);
    };
  }, [closing]);

  const attachOverlay = useCallback((node: HTMLDivElement) => {
    node.focus({ preventScroll: true });
    // Capture non-zoom wheel events before TransformWrapper so scrolling always snaps back.
    const handleWheel = (event: WheelEvent) => {
      if (latest.current.closing || event.ctrlKey || event.metaKey) {
        return;
      }
      if (event.deltaX !== 0 || event.deltaY !== 0) {
        event.preventDefault();
        latest.current.onScrollClose(event);
      }
    };
    node.addEventListener('wheel', handleWheel, { capture: true, passive: false });
    return () => node.removeEventListener('wheel', handleWheel, { capture: true });
  }, []);

  return (
    // Focusable region covering the reader while one page is zoomed; double-click toggles full
    // screen and Option-double-click snaps back, matching the single-photo viewer.
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div
      ref={attachOverlay}
      role="region"
      aria-label={`Zoomed view of ${entry.name}`}
      data-closing={closing ? '' : undefined}
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={-1}
      className={cn(
        'absolute inset-0 z-10 focus-visible:outline-none',
        closing ? 'pointer-events-none' : 'cursor-grab active:cursor-grabbing',
      )}
      onContextMenu={onContextMenu}
      onDoubleClick={(event) => (event.altKey ? onClose() : onFullScreen())}
    >
      <div
        className={cn(
          'fullscreen:bg-black pointer-events-none absolute inset-0 bg-black/90 transition-opacity duration-200 ease-out',
          closing ? 'opacity-0' : 'opacity-100',
        )}
      />
      <div
        ref={markOnScreen}
        className={cn(
          'relative size-full transition-opacity duration-200 ease-out',
          closing?.fadePhoto ? 'opacity-0' : 'opacity-100',
        )}
      >
        {mediaUrl === null ? (
          <Unavailable
            title="Unable to display this page"
            shortTitle="Can’t open this page"
            description="The original may be missing or use an unsupported format."
          />
        ) : (
          <TransformWrapper
            ref={zoomRef}
            key={request.id}
            centerOnInit
            centerZoomedOut
            minScale={1}
            maxScale={MAX_ZOOM}
            wheel={{ activationKeys: (keys) => keys.includes('Control') || keys.includes('Meta') }}
            trackPadPanning={{ disabled: true }}
            doubleClick={{ disabled: true }}
            onZoomStop={({ instance, state }) => {
              if (
                !latest.current.closing &&
                applied.current &&
                instance.animation === null &&
                state.scale <= 1.01
              ) {
                latest.current.onClose();
              }
            }}
          >
            <ZoomedPageImage src={src} alt={entry.name} request={request} onApplied={markApplied} />
          </TransformWrapper>
        )}
      </div>
    </div>
  );
}
