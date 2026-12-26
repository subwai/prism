import { keyDistance } from '#components/capped-scroll/capped-scroll';
import { useCappedVirtualizer } from '#components/capped-scroll/use-capped-virtualizer';
import { useEntryMenu, useEntryMenuBelow, useRenameEntry } from '#components/entry-menu';
import { pageToTurnTo } from '#components/gallery/reader/page-turns';
import { PageZoom } from '#components/gallery/reader/page-zoom';
import { Page, pageAt, resizeRenderedPages } from '#components/gallery/reader/reader-page';
import { usePageZoom } from '#components/gallery/reader/use-page-zoom';
import { useFullScreen } from '#components/viewer/use-full-screen';
import { useIdlePointer } from '#components/viewer/use-idle-pointer';
import { useSlideshowTimer } from '#components/viewer/use-slideshow-timer';
import { ViewerAnnouncement } from '#components/viewer/viewer-announcement';
import { ViewerToolbar } from '#components/viewer/viewer-toolbar';
import { READER_FITS, type ReaderFit } from '#data/entries';
import type { GalleryView } from '#data/views/gallery-view';
import { useViewEntries, useViewState } from '#hooks/use-view';
import { useViewParams } from '#hooks/use-view-params';
import { useCommands } from '#keyboard/commands';
import { cn, FloatingControls, mergeRefs, Placeholder } from '@prism/design-system';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

// A virtualizer, here TanStack Virtual's, mounts only the rows near the screen, so a long list
// stays light. Overscan is the rows past the edges that stay mounted, so a scroll finds them ready.

const ROW_CLASS: Record<ReaderFit, string> = {
  height: 'absolute top-0 left-0 flex min-w-full justify-center',
  screen: 'absolute top-0 left-0 flex w-full items-center justify-center',
  width: 'absolute top-0 left-0 w-full',
};

/**
 * The pages, one below the other, sized to fit the screen, the window's width, or its height.
 * Up, Down, Space and Page Up and Down scroll, while Left and Right turn to the page before or
 * after, as a slideshow does a page at a time. Any individual page can be zoomed in (pinch,
 * ⌘-scroll, Option-double-click, or actual-size) and snaps back when scrolling, turning pages,
 * or pressing Escape. Nothing is selected; `onPage` is called with the page at the top. Like the
 * viewer, it goes full screen, with its controls and the pointer hiding while the pointer rests.
 */
export function Pages({
  view,
  fit,
  onFitChange,
  onPage,
}: {
  view: GalleryView;
  fit: ReaderFit;
  onFitChange: (fit: ReaderFit) => void;
  onPage: (index: number) => void;
}) {
  // TanStack Virtual's virtualizer changes in place, so React Compiler would keep showing
  // the rows it first rendered.
  'use no memo';
  const showEntryMenu = useEntryMenu();
  const showEntryMenuBelow = useEntryMenuBelow();
  const rename = useRenameEntry();
  const scroller = useRef<HTMLElement | null>(null);
  const [viewport, setViewport] = useState({ height: 0, width: 0 });
  const ready = viewport.width > 0 && viewport.height > 0;
  const { count } = useViewState(view);
  const { virtualizer, measure, scrollBy, scrollToIndex, scrollingTo, shift, size, wheel } =
    useCappedVirtualizer({
      // None until the reader has a size: pages of no height would all fit on screen, and a
      // reader of a whole library would render every one of its million pages at once.
      count: ready ? count : 0,
      // Fit-height and fit-screen fill the viewport height; fit-width estimates `--aspect-page`.
      estimateSize: () => (fit === 'width' ? viewport.width * Math.SQRT2 : viewport.height),
      getScrollElement: () => scroller.current,
      onChange(instance) {
        if (!instance.isScrolling) {
          resizeRenderedPages(instance);
        }
        onPage(pageAt(instance));
      },
      overscan: 2,
    });
  const page = pageAt(virtualizer);
  const items = virtualizer.getVirtualItems();
  const at = useViewEntries(
    view,
    Math.min(page, items[0]?.index ?? page),
    Math.max(page, items.at(-1)?.index ?? page) + 1,
  );
  const {
    closeZoom,
    finishClose,
    handleZoomKeyDown,
    liftedIndex,
    markPresented,
    pinchZoom,
    scrollFromSnapBack,
    targetImageFor,
    toggleZoom,
    zoomAtEvent,
    zoomState,
    zoomed,
  } = usePageZoom({ at, count, fit, page, scrollBy, scrollToIndex, view, viewport, virtualizer });

  const updateSize = useCallback((width: number, height: number) => {
    setViewport((previous) =>
      previous.width === width && previous.height === height ? previous : { height, width },
    );
  }, []);

  // Takes focus when replacing another view, and measures during commit for the first frame.
  const attach = useCallback(
    (node: HTMLElement) => {
      scroller.current = node;
      if (document.activeElement === document.body) {
        node.focus();
      }
      updateSize(node.clientWidth, node.clientHeight);
      const observer = new ResizeObserver(([entry]) =>
        updateSize(entry?.contentRect.width ?? 0, entry?.contentRect.height ?? 0),
      );
      observer.observe(node);
      return () => {
        observer.disconnect();
        scroller.current = null;
      };
    },
    [updateSize],
  );

  // Forget measured heights when fit or viewport size changes, keeping the top page in place.
  const rowMetric = fit === 'width' ? viewport.width : viewport.height;
  useEffect(() => {
    if (fit !== 'height') {
      virtualizer.scrollElement?.scrollTo({ left: 0 });
    }
    const top = scrollingTo() ?? pageAt(virtualizer);
    measure();
    scrollToIndex(top, { align: 'start' });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a new fit or viewport size makes measured heights stale.
  }, [virtualizer, measure, scrollToIndex, scrollingTo, fit, rowMetric]);

  function changeFit(next: ReaderFit) {
    closeZoom();
    onFitChange(next);
  }

  function turn(direction: 1 | -1) {
    closeZoom();
    const scrollOffset = virtualizer.scrollOffset ?? 0;
    const next = pageToTurnTo({
      count,
      direction,
      pageAtTop: virtualizer.getVirtualItemForOffset(scrollOffset + 1),
      scrollOffset,
      // Quick presses each turn one more, from the page the last turn still heads for.
      turningTo: scrollingTo(),
    });
    scrollToIndex(next, {
      align: 'start',
      smooth: !matchMedia('(prefers-reduced-motion: reduce)').matches,
    });
  }

  // The keys that scroll by a distance move a list over the cap by its own pixels, as the
  // browser moves one that fits, rather than by as many more as its scroller is short.
  function scrollWithKey(event: React.KeyboardEvent) {
    const distance = keyDistance(event.nativeEvent, virtualizer.scrollRect?.height ?? 0);
    if (
      distance !== null &&
      !event.defaultPrevented &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      scrollBy(distance)
    ) {
      event.preventDefault();
    }
  }

  const { slideshow, setSlideshow } = useViewParams();
  const playing = slideshow && count > 1;
  useSlideshowTimer(playing, at(page), () => (page < count - 1 ? turn(1) : setSlideshow(false)));
  const { fullScreen, ref: fullScreenRef, toggle: toggleFullScreen } = useFullScreen();
  const idleRef = useIdlePointer(fullScreen);
  function fullScreenPages() {
    scroller.current?.focus({ preventScroll: true });
    toggleFullScreen();
  }
  const activeIndex = zoomed?.index ?? page;
  const activeEntry = zoomed?.entry ?? at(page);
  const commands = useCommands(
    {
      actualSize: toggleZoom,
      contextMenu: () =>
        activeEntry &&
        showEntryMenuBelow(activeEntry, () =>
          scroller.current?.querySelector(`[data-index="${activeIndex}"] img`),
        ),
      fullScreen: fullScreenPages,
      next: () => turn(1),
      previous: () => turn(-1),
      rename: () => activeEntry && rename(activeEntry),
      slideshow: () => setSlideshow(!slideshow),
      togglePageFit: () =>
        changeFit(READER_FITS[(READER_FITS.indexOf(fit) + 1) % READER_FITS.length] ?? 'screen'),
    },
    { fallback: true },
  );
  const ref = useMemo(
    () => mergeRefs(fullScreenRef, idleRef, commands),
    [fullScreenRef, idleRef, commands],
  );
  const scrollerRef = useMemo(
    () => mergeRefs(attach, wheel, pinchZoom),
    [attach, wheel, pinchZoom],
  );
  const [focused, setFocused] = useState(false);
  return (
    // Notes when focus comes and goes inside, to announce turning pages only then.
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <section
      ref={ref}
      aria-label="Reader"
      className="group fullscreen:bg-black fullscreen:fixed relative flex min-h-0 flex-1 flex-col overflow-hidden data-idle:cursor-none data-idle:**:cursor-none"
      data-keys="viewerFocus"
      data-layer-keys="readerShown"
      onKeyDown={handleZoomKeyDown}
      onFocus={() => setFocused(true)}
      onBlur={(event) => !event.currentTarget.contains(event.relatedTarget) && setFocused(false)}
    >
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <section
        ref={scrollerRef}
        className={cn(
          'ease-swift relative min-h-0 flex-1 scrollbar-gutter-stable transition-[filter] duration-240 focus-visible:outline-none',
          fit === 'height' ? 'overflow-auto' : 'overflow-x-hidden overflow-y-auto',
          zoomed && 'blur-xs',
        )}
        aria-label="Pages"
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        tabIndex={0}
        onDoubleClick={(event) => (event.altKey ? zoomAtEvent(event) : fullScreenPages())}
        onKeyDown={scrollWithKey}
      >
        <ViewerAnnouncement
          focused={focused}
          playing={playing}
          entry={activeEntry ?? null}
          index={activeIndex}
          count={count}
        />
        <div
          className={cn('relative', fit === 'height' ? 'min-w-full' : 'w-full')}
          style={{ height: size }}
        >
          {items.map((item) => {
            const entry = at(item.index);
            return (
              // oxlint-disable-next-line jsx-a11y/no-static-element-interactions
              <div
                key={item.key}
                ref={virtualizer.measureElement}
                data-index={item.index}
                className={cn(ROW_CLASS[fit], item.index === liftedIndex && 'invisible')}
                style={{
                  ...(fit === 'width' ? {} : { height: viewport.height }),
                  transform: `translateY(${item.start - shift}px)`,
                }}
                onContextMenu={(event) => entry && showEntryMenu(event, entry)}
              >
                {entry ? <Page entry={entry} fit={fit} /> : <Placeholder />}
              </div>
            );
          })}
        </div>
      </section>
      {zoomState && (
        <PageZoom
          key={zoomState.request.id}
          request={zoomState.request}
          closing={zoomState.kind === 'closing'}
          getTargetImage={() => targetImageFor(zoomState.request.index)}
          onPresented={() => markPresented(zoomState.request.id)}
          onClose={closeZoom}
          onClosed={() => finishClose(zoomState.request.id)}
          onScrollClose={scrollFromSnapBack}
          onFullScreen={fullScreenPages}
          onContextMenu={(event) => showEntryMenu(event, zoomState.request.entry)}
        />
      )}
      <FloatingControls position="top">
        <ViewerToolbar
          item="page"
          index={activeIndex}
          count={count}
          pageFit={fit}
          onPageFit={changeFit}
          actualSize={activeEntry ? 'available' : 'unavailable'}
          zoomed={zoomed !== null}
          fullScreen={fullScreen}
          onFullScreen={fullScreenPages}
        />
      </FloatingControls>
    </section>
  );
}
