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

type ZoomState =
  | { kind: 'open'; presented: boolean; request: ZoomRequest; view: GalleryView }
  | { kind: 'closing'; presented: boolean; request: ZoomRequest; view: GalleryView };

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
 * Option-double-click or the actual-size command, and animates snapping back when the user
 * scrolls, presses a scroll key or Escape, turns pages, or switches views.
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
  const [state, setState] = useState<ZoomState | null>(null);
  const nextId = useRef(0);
  const activeState = state?.view === view ? state : null;
  const zoomed = activeState?.kind === 'open' ? activeState.request : null;

  const latest = useRef({ at, isOpen: activeState?.kind === 'open', view, virtualizer });
  useLayoutEffect(() => {
    latest.current = { at, isOpen: activeState?.kind === 'open', view, virtualizer };
  });

  const openZoom = useCallback(
    (request: Omit<ZoomRequest, 'id'>) => {
      nextId.current += 1;
      setState({
        kind: 'open',
        presented: false,
        request: { ...request, id: nextId.current },
        view,
      });
    },
    [view],
  );

  /** Marks `id` as painted on screen so the reader hides the underlying page without blinking. */
  const markPresented = useCallback((id: number) => {
    setState((current) => (current?.request.id === id ? { ...current, presented: true } : current));
  }, []);

  const closeZoom = useCallback(() => {
    if (!latest.current.isOpen) {
      return;
    }
    const instant = matchMedia('(prefers-reduced-motion: reduce)').matches;
    setState((current) => {
      if (!current || current.kind === 'closing') {
        return current;
      }
      return instant
        ? null
        : {
            kind: 'closing',
            presented: current.presented,
            request: current.request,
            view: current.view,
          };
    });
    latest.current.virtualizer.scrollElement?.focus({ preventScroll: true });
  }, []);

  /** Removes the overlay once its snap-back animation ends, ignoring stale animations. */
  const finishClose = useCallback((id: number) => {
    setState((current) => (current?.request.id === id ? null : current));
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
      const scaleFactor = Math.min(1.5, Math.max(1.05, 1 - event.deltaY * 0.01));
      nextId.current += 1;
      setState({
        kind: 'open',
        presented: false,
        request: {
          entry,
          id: nextId.current,
          index,
          point: { clientX: event.clientX, clientY: event.clientY },
          scaleFactor,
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

  /** Finds the rendered `<img>` for page `index` in the reader scroller, if mounted. */
  const targetImageFor = useCallback((index: number) => {
    const row = latest.current.virtualizer.scrollElement?.querySelector(`[data-index="${index}"]`);
    return (
      row?.querySelector<HTMLImageElement>('img:not([alt=""])') ??
      row?.querySelector<HTMLImageElement>('img') ??
      null
    );
  }, []);

  return {
    closeZoom,
    finishClose,
    handleZoomKeyDown,
    liftedIndex: activeState?.presented ? activeState.request.index : null,
    markPresented,
    pinchZoom,
    scrollFromSnapBack,
    targetImageFor,
    toggleZoom,
    zoomAtEvent,
    zoomState: activeState,
    zoomed,
  };
}
