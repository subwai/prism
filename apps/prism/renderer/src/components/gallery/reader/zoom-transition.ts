import type { ZoomRequest } from '#components/gallery/reader/page-zoom';
import type { ReactZoomPanPinchContentRef } from 'react-zoom-pan-pinch';

/** Matches the single-photo viewer so large photos can zoom well past actual size. */
export const MAX_ZOOM = 20;

/** Minimum zoom when explicitly zooming in on a photo already near or smaller than the window. */
const MIN_ZOOM_IN = 2;

/** Minimum zoom multiplier past the page's currently displayed size when zooming in explicitly. */
const MIN_ZOOM_STEP = 1.5;

/** How long entering zoom and snapping back take to animate. */
export const ZOOM_TRANSITION_MS = 200;

/** Painted rectangle of `image` on screen, excluding letterbox space under `object-fit: contain`. */
function paintedImageRect(image: HTMLImageElement) {
  const box = image.getBoundingClientRect();
  if (
    getComputedStyle(image).objectFit !== 'contain' ||
    !image.naturalWidth ||
    !image.naturalHeight
  ) {
    return box;
  }
  const scale = Math.min(box.width / image.naturalWidth, box.height / image.naturalHeight);
  const width = image.naturalWidth * scale;
  const height = image.naturalHeight * scale;
  return new DOMRect(
    box.left + (box.width - width) / 2,
    box.top + (box.height - height) / 2,
    width,
    height,
  );
}

/**
 * The `(x, y, scale)` inside `TransformWrapper` that places the zoomed photo pixel-for-pixel on
 * top of `target` (the underlying reader page's image), or `null` if `target` is not available.
 */
function pageTransform(controls: ReactZoomPanPinchContentRef, target: HTMLImageElement | null) {
  const wrapper = controls.instance.wrapperComponent;
  const content = controls.instance.contentComponent?.querySelector('img');
  if (!wrapper || !content || !target || content.offsetWidth <= 0) {
    return null;
  }
  const targetRect = paintedImageRect(target);
  const wrapperRect = wrapper.getBoundingClientRect();
  const scale = targetRect.width / content.offsetWidth;
  if (!Number.isFinite(scale) || scale <= 0) {
    return null;
  }
  return {
    left: targetRect.left - wrapperRect.left,
    scale,
    top: targetRect.top - wrapperRect.top,
  };
}

/**
 * Places the zoom layer on top of `target` (matching the reader page's current fit and scroll
 * position), then zooms smoothly into the requested scale.
 *
 * Pinch gestures zoom directly from the page's exact rect around the pointer without clamping
 * to viewport bounds (so a partially scrolled page never teleports on the first pinch frame);
 * button, shortcut and Option-double-click zooms glide smoothly over 200 ms.
 */
export function animateZoomIn(
  controls: ReactZoomPanPinchContentRef,
  image: HTMLImageElement,
  target: HTMLImageElement | null,
  request: ZoomRequest,
) {
  const start = pageTransform(controls, target);
  if (start) {
    controls.setTransform(start.left, start.top, start.scale, 0);
  } else {
    controls.centerView(1, 0);
  }
  const startScale = start?.scale ?? 1;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const actualScale = image.naturalWidth / image.offsetWidth;
  if (request.scaleFactor !== undefined) {
    const targetScale = Math.min(
      Math.max(startScale * request.scaleFactor, startScale * 1.05),
      MAX_ZOOM,
    );
    const wrapper = controls.instance.wrapperComponent;
    if (start && request.point && wrapper) {
      const wrapperRect = wrapper.getBoundingClientRect();
      const pointerLeft = request.point.clientX - wrapperRect.left;
      const pointerTop = request.point.clientY - wrapperRect.top;
      const ratio = targetScale / start.scale;
      controls.setTransform(
        pointerLeft - (pointerLeft - start.left) * ratio,
        pointerTop - (pointerTop - start.top) * ratio,
        targetScale,
        0,
      );
      return;
    }
    controls.centerView(targetScale, 0).catch(() => null);
    return;
  }

  const duration = reducedMotion ? 0 : ZOOM_TRANSITION_MS;
  const targetScale = Math.min(
    Math.max(actualScale, startScale * MIN_ZOOM_STEP, MIN_ZOOM_IN),
    MAX_ZOOM,
  );
  if (request.point) {
    controls
      .zoomToPoint(targetScale, request.point.clientX, request.point.clientY, duration, 'easeOut')
      .catch(() => null);
  } else {
    controls.centerView(targetScale, duration, 'easeOut').catch(() => null);
  }
}

/**
 * Animates the zoomed photo back onto `target` (the underlying reader page's image), or back to
 * the centre of the viewport if that page is no longer on screen.
 */
export function animateSnapBack(
  controls: ReactZoomPanPinchContentRef,
  target: HTMLImageElement | null,
  durationMs = ZOOM_TRANSITION_MS,
) {
  const destination = pageTransform(controls, target);
  if (destination) {
    return controls.setTransform(
      destination.left,
      destination.top,
      destination.scale,
      durationMs,
      'easeOut',
    );
  }
  return controls.centerView(1, durationMs, 'easeOut');
}
