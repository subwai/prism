import {
  keyDistance,
  type ListVirtualizer,
  type ScrollAlign,
  wheelDistance,
} from '#components/capped-scroll/capped-scroll';
import type { ZoomRequest } from '#components/gallery/reader/page-zoom';
import { pageAt } from '#components/gallery/reader/reader-page';
import type { ReaderFit } from '#data/entries';
import type { GalleryView } from '#data/views/gallery-view';
import type { PhotoEntry } from '@prism/shared';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';

/** The index of the reader page containing `target`, if any. */
function pageIndexFromTarget(target: EventTarget | null): number | null {
  if (!(target instanceof Element)) {
    return null;
  }
  const value = target.closest<HTMLElement>('[data-index]')?.dataset.index;
  if (value === undefined) {
    return null;
  }
  const index = Number(value);
  return Number.isInteger(index) ? index : null;
}

/**
 * Manages temporary per-page zoom in the reader: opens zoom from pinch, ⌘-scroll,
 * Option-double-click or the actual-size command, and snaps back when the user scrolls,
 * presses a scroll key or Escape, or switches views.
 */
export function usePageZoom({
  at,
  count,
  fit,
  page,
  scrollBy,
  scrollToIndex,
  view,
  viewport,
  virtualizer,
}: {
  at: (index: number) => PhotoEntry | undefined;
  count: number;
  fit: ReaderFit;
  page: number;
  scrollBy: (distance: number) => boolean;
  scrollToIndex: (index: number, options: { align: ScrollAlign; smooth?: boolean }) => void;
  view: GalleryView;
  viewport: { height: number; width: number };
  virtualizer: ListVirtualizer;
}) {
  // Paired with `view` so a new view (such as a filter or sort change) drops zoom during render.
  const [state, setState] = useState<{ request: ZoomRequest; view: GalleryView } | null>(null);
  const zoomed = state?.view === view ? state.request : null;

  const latest = useRef({ at, view, virtualizer });
  useLayoutEffect(() => {
    latest.current = { at, view, virtualizer };
  });

  const openZoom = useCallback((request: ZoomRequest) => setState({ request, view }), [view]);

  const closeZoom = useCallback(() => {
    setState(null);
    latest.current.virtualizer.scrollElement?.focus({ preventScroll: true });
  }, []);

  /** Toggles zoom on the current page (or closes an open zoom). */
  function toggleZoom() {
    if (zoomed) {
      closeZoom();
      return;
    }
    const entry = at(page);
    if (entry) {
      openZoom({ entry, index: page });
    }
  }

  /** Zooms into the page containing `target`, anchored around the pointer coordinates. */
  function zoomAtEvent(event: React.MouseEvent) {
    const index = pageIndexFromTarget(event.target) ?? page;
    const entry = at(index);
    if (entry) {
      openZoom({
        entry,
        index,
        point: { clientX: event.clientX, clientY: event.clientY },
      });
    }
  }

  /** Ref callback for the scroller: pinching or ⌘-scrolling in opens zoom on the hovered page. */
  const pinchZoom = useCallback((node: HTMLElement) => {
    const handleWheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey)) {
        return;
      }
      // Prevent Chromium from zooming the whole app window on Ctrl/Cmd+wheel inside the reader.
      event.preventDefault();
      if (event.deltaY >= 0) {
        return;
      }
      const { at: entryAt, view: currentView, virtualizer: instance } = latest.current;
      const index = pageIndexFromTarget(event.target) ?? pageAt(instance);
      const entry = entryAt(index);
      if (!entry) {
        return;
      }
      const scale = Math.min(1.5, Math.max(1.1, 1 - event.deltaY * 0.01));
      setState({
        request: {
          entry,
          index,
          point: { clientX: event.clientX, clientY: event.clientY },
          scale,
        },
        view: currentView,
      });
    };
    node.addEventListener('wheel', handleWheel, { passive: false });
    return () => node.removeEventListener('wheel', handleWheel);
  }, []);

  /** Snaps back on a regular wheel or trackpad scroll and forwards that scroll to the reader. */
  function scrollFromSnapBack(event: WheelEvent) {
    closeZoom();
    const deltaY = wheelDistance(event, false, viewport.height);
    const deltaX = fit === 'height' ? wheelDistance(event, true, viewport.width) : 0;
    if (!scrollBy(deltaY)) {
      virtualizer.scrollElement?.scrollBy({ left: deltaX, top: deltaY });
    }
  }

  /** Handles Escape and scrolling keys while zoomed, snapping back to the reader. */
  function handleZoomKeyDown(event: React.KeyboardEvent) {
    if (!zoomed) {
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      closeZoom();
      return;
    }
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      closeZoom();
      scrollToIndex(event.key === 'Home' ? 0 : count - 1, { align: 'start' });
      return;
    }
    const distance = keyDistance(event.nativeEvent, virtualizer.scrollRect?.height ?? 0);
    if (distance !== null) {
      event.preventDefault();
      closeZoom();
      if (!scrollBy(distance)) {
        virtualizer.scrollElement?.scrollBy({ top: distance });
      }
    }
  }

  return {
    closeZoom,
    handleZoomKeyDown,
    pinchZoom,
    scrollFromSnapBack,
    toggleZoom,
    zoomAtEvent,
    zoomed,
  };
}
