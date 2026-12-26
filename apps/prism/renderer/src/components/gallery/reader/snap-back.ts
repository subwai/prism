import type { ReactZoomPanPinchContentRef } from 'react-zoom-pan-pinch';

/** How long a zoomed reader page takes to glide back into place on snap-back. */
export const SNAP_BACK_MS = 200;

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
 * Animates the zoomed photo back onto `target` (the underlying reader page's image), or back to
 * the centre of the viewport if that page is no longer on screen.
 */
export function animateSnapBack(
  controls: ReactZoomPanPinchContentRef,
  target: HTMLImageElement | null,
  durationMs = SNAP_BACK_MS,
) {
  const wrapper = controls.instance.wrapperComponent;
  const content = controls.instance.contentComponent?.querySelector('img');
  if (wrapper && content && target && content.offsetWidth > 0) {
    const targetRect = paintedImageRect(target);
    const wrapperRect = wrapper.getBoundingClientRect();
    const scale = targetRect.width / content.offsetWidth;
    if (Number.isFinite(scale) && scale > 0) {
      return controls.setTransform(
        targetRect.left - wrapperRect.left,
        targetRect.top - wrapperRect.top,
        scale,
        durationMs,
        'easeOut',
      );
    }
  }
  return controls.centerView(1, durationMs, 'easeOut');
}
