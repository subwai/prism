import {
  animateZoomIn,
  MAX_ZOOM,
  startSnapBack,
  ZOOM_TRANSITION_MS,
} from '#components/gallery/reader/zoom-transition';
import { Unavailable } from '#components/viewer/unavailable';
import { isHostLibrary } from '#data/hosts/host-media-urls';
import { useCachedThumbnail, useLibrary, useThumbnailResult } from '#hooks/use-library';
import { cn } from '@prism/design-system';
import type { PhotoEntry } from '@prism/shared';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  type ReactZoomPanPinchContentRef,
  TransformComponent,
  TransformWrapper,
  useTransformContext,
} from 'react-zoom-pan-pinch';

/** Which reader page to zoom into, and where the gesture started. */
export interface ZoomRequest {
  /** Monotonic identifier so a new zoom replaces any closing animation cleanly. */
  id: number;
  /** Index of the zoomed page in the reader's view. */
  index: number;
  entry: PhotoEntry;
  /** Pointer position to anchor zoom around, or undefined to zoom around the centre. */
  point?: { clientX: number; clientY: number };
  /** Initial zoom multiplier from a pinch gesture; undefined zooms smoothly to actual size. */
  scaleFactor?: number;
}

/**
 * The zoomed `<img>` inside `TransformWrapper`. Starts at the underlying page's exact rectangle
 * and zooms smoothly into the requested scale once both controls and image dimensions are ready.
 */
function ZoomedPageImage({
  src,
  alt,
  request,
  closing,
  getTargetImage,
  onApplied,
}: {
  src: string;
  alt: string;
  request: ZoomRequest;
  closing: boolean;
  getTargetImage: () => HTMLImageElement | null;
  onApplied: () => void;
}) {
  const zoom = useTransformContext();
  const applied = useRef(false);
  const controlsRef = useRef<ReactZoomPanPinchContentRef | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const [ready, setReady] = useState(false);

  const latestTarget = useRef(getTargetImage);
  useLayoutEffect(() => {
    latestTarget.current = getTargetImage;
  });

  const applyInitialZoom = useCallback(() => {
    const controls = controlsRef.current;
    const image = imageRef.current;
    if (applied.current || !controls || !image || !image.offsetWidth || !image.naturalWidth) {
      return;
    }
    applied.current = true;
    animateZoomIn(controls, image, latestTarget.current(), request);
    setReady(true);
    onApplied();
  }, [onApplied, request]);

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
        className={cn(
          'block max-h-[100cqh] max-w-[100cqw] transition-shadow duration-240 ease-swift',
          closing ? 'shadow-none' : 'shadow-photo',
          !ready && 'invisible',
        )}
        onLoad={applyInitialZoom}
      />
    </TransformComponent>
  );
}

/**
 * Full-viewport zoom layer for one reader page over a translucent blurred backdrop. Dragging
 * pans and pinching or ⌘-scrolling adjusts zoom; any regular scroll, page turn, Escape, or
 * pinching back out to 1× glides the lifted photo back into its live page slot. For Prism Host
 * photos, starts from the cached preview and upgrades to the full original.
 */
export function PageZoom({
  request,
  closing,
  getTargetImage,
  onPresented,
  onClose,
  onClosed,
  onScrollClose,
  onFullScreen,
  onContextMenu,
}: {
  request: ZoomRequest;
  /** True while snapping back into the reader page slot. */
  closing: boolean;
  /** Finds the underlying page image in the reader to glide back onto. */
  getTargetImage: () => HTMLImageElement | null;
  /** Called once the zoomed image is positioned on screen, so the underlying page can hide. */
  onPresented: () => void;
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
  // Keep bounds active during mouse drag panning, but disabled during pinch gestures so a
  // partially scrolled page zooms smoothly around the pointer instead of teleporting into view.
  const [panning, setPanning] = useState(false);
  // Only dissolve the photo itself if its underlying reader page scrolled off screen mid-snap-back.
  const [targetLost, setTargetLost] = useState(false);

  const latest = useRef({ closing, getTargetImage, onClose, onClosed, onPresented, onScrollClose });
  useLayoutEffect(() => {
    latest.current = { closing, getTargetImage, onClose, onClosed, onPresented, onScrollClose };
  });

  const markApplied = useCallback(() => {
    applied.current = true;
    latest.current.onPresented();
  }, []);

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
    const fallbackTimer = setTimeout(done, controls ? ZOOM_TRANSITION_MS + 80 : ZOOM_TRANSITION_MS);
    const stop = controls
      ? startSnapBack({
          controls,
          durationMs: ZOOM_TRANSITION_MS,
          getTarget: () => latest.current.getTargetImage(),
          onDone: done,
          onTargetLost: () => setTargetLost(true),
        })
      : undefined;
    return () => {
      finished = true;
      stop?.();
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
      {/* Plain dim tint (pages blur directly so the window's dark gradient never bands). */}
      <div
        className={cn(
          'ease-swift pointer-events-none absolute inset-0 bg-black/35 transition-opacity duration-240 starting:opacity-0',
          closing ? 'opacity-0' : 'opacity-100',
        )}
      />
      <div
        ref={markOnScreen}
        className={cn(
          'ease-swift relative size-full transition-opacity duration-240',
          closing && (targetLost || mediaUrl === null) ? 'opacity-0' : 'opacity-100',
        )}
      >
        {mediaUrl === null ? (
          <Unavailable
            title="Unable to display this page"
            shortTitle="Can’t open this page"
            description="The original may be missing or use an unsupported format."
          />
        ) : (
          // No `centerOnInit`: it runs after `onInit` and would overwrite the starting page rect.
          // `centerZoomedOut` keeps portrait pages centred horizontally when zooming out (never
          // snapping to the left edge), while `limitToBounds={panning}` lets live pinch zoom
          // freely around the pointer before `handleAlignToBounds` eases any overhang into view.
          <TransformWrapper
            ref={zoomRef}
            key={request.id}
            centerZoomedOut
            limitToBounds={panning}
            minScale={1}
            maxScale={MAX_ZOOM}
            wheel={{ activationKeys: (keys) => keys.includes('Control') || keys.includes('Meta') }}
            trackPadPanning={{ disabled: true }}
            doubleClick={{ disabled: true }}
            onPanningStart={() => setPanning(true)}
            onPanningStop={() => setPanning(false)}
            onZoomStop={({ state }) => {
              if (!latest.current.closing && applied.current && state.scale <= 1.01) {
                latest.current.onClose();
              }
            }}
          >
            <ZoomedPageImage
              src={src}
              alt={entry.name}
              request={request}
              closing={closing}
              getTargetImage={getTargetImage}
              onApplied={markApplied}
            />
          </TransformWrapper>
        )}
      </div>
    </div>
  );
}
