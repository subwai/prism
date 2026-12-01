import { keyDistance, type ListVirtualizer } from '#components/capped-scroll/capped-scroll';
import { useCappedVirtualizer } from '#components/capped-scroll/use-capped-virtualizer';
import { useEntryMenu, useEntryMenuBelow, useRenameEntry } from '#components/entry-menu';
import { pageToTurnTo } from '#components/gallery/reader/page-turns';
import { Page, pageAt } from '#components/gallery/reader/reader-page';
import { useFullScreen } from '#components/viewer/use-full-screen';
import { useIdlePointer } from '#components/viewer/use-idle-pointer';
import { useSlideshowTimer } from '#components/viewer/use-slideshow-timer';
import { ViewerAnnouncement } from '#components/viewer/viewer-announcement';
import { ViewerToolbar } from '#components/viewer/viewer-toolbar';
import type { GalleryView } from '#data/views/gallery-view';
import { useViewEntries, useViewState } from '#hooks/use-view';
import { useViewParams } from '#hooks/use-view-params';
import { useCommands } from '#keyboard/commands';
import { FloatingControls, mergeRefs, Placeholder } from '@prism/design-system';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

// A virtualizer, here TanStack Virtual's, mounts only the rows near the screen, so a long list
// stays light.
// Overscan is the rows past the edges of the screen that stay mounted, so a scroll finds them
// ready.

/**
 * Sizes every page that is rendered now, once scrolling rests.
 *
 * While turning, the virtualizer ignores pages resizing far from the one it turns to,
 * and their observer does not report them again, so they would keep their estimated
 * height and leave a gap. Sizing the rendered pages directly whenever scrolling rests
 * catches them up.
 */
function resizeRenderedPages(instance: ListVirtualizer) {
  for (const node of instance.elementsCache.values()) {
    if (node.isConnected) {
      instance.resizeItem(
        instance.indexFromElement(node),
        instance.options.measureElement(node, undefined, instance),
      );
    }
  }
}

/**
 * The pages, one below the other at `width` or the window's, whichever is narrower, scrolling
 * as a web page does: Up, Down, Space and Page Up and Down scroll, while Left and Right turn to
 * the page before or after, as a slideshow does a page at a time. Nothing is selected; `onPage`
 * is called with the page at the top. Like the viewer, it goes full screen, with its controls and
 * the pointer hiding while the pointer rests.
 */
export function Pages({
  view,
  width,
  onPage,
}: {
  view: GalleryView;
  width: number;
  onPage: (index: number) => void;
}) {
  // TanStack Virtual's virtualizer changes in place, so React Compiler would keep showing
  // the rows it first rendered.
  'use no memo';
  const showEntryMenu = useEntryMenu();
  const showEntryMenuBelow = useEntryMenuBelow();
  const rename = useRenameEntry();
  const scroller = useRef<HTMLElement | null>(null);
  const [available, setAvailable] = useState(0);
  const column = Math.min(width, available);
  const { count } = useViewState(view);
  const { virtualizer, measure, scrollBy, scrollToIndex, scrollingTo, shift, size, wheel } =
    useCappedVirtualizer({
      // None until the column has a width: pages of no height would all fit on screen, and a
      // reader of a whole library would render every one of its million pages at once.
      count: column > 0 ? count : 0,
      // As tall as `--aspect-page` until measured.
      estimateSize: () => column * Math.SQRT2,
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
  // Content that loads into a view that replaced the one with focus, as going to another
  // folder from the toolbar does, takes it, so the keys work at once; see the collection.
  // Measured while committing, so the first frame already lays pages out at their width.
  const attach = useCallback((node: HTMLElement) => {
    scroller.current = node;
    if (document.activeElement === document.body) {
      node.focus();
    }
    setAvailable(node.clientWidth);
    const observer = new ResizeObserver(([entry]) => setAvailable(entry?.contentRect.width ?? 0));
    observer.observe(node);
    return () => {
      observer.disconnect();
      scroller.current = null;
    };
  }, []);
  // Pages laid out at the old width keep its height until the virtualizer forgets it; the
  // page at the top stays there. This scroll is instant, so it stops a page turn still
  // scrolling, as when the window settles its width mid-turn; the page being turned to goes to
  // the top instead, or the turn would be lost.
  useEffect(() => {
    const top = scrollingTo() ?? pageAt(virtualizer);
    measure();
    scrollToIndex(top, { align: 'start' });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a new width is what makes them stale.
  }, [virtualizer, measure, scrollToIndex, scrollingTo, column]);
  function turn(direction: 1 | -1) {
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
  // A slideshow turns a page at a time, stopping at the last.
  useSlideshowTimer(playing, at(page), () => {
    if (page < count - 1) {
      turn(1);
    } else {
      setSlideshow(false);
    }
  });
  const { fullScreen, ref: fullScreenRef, toggle: toggleFullScreen } = useFullScreen();
  // In full screen, the controls and the pointer hide while the pointer rests.
  const idleRef = useIdlePointer(fullScreen);
  // The keys scroll what has focus, so the pages take it, from a control or elsewhere.
  function fullScreenPages() {
    scroller.current?.focus({ preventScroll: true });
    toggleFullScreen();
  }
  const commands = useCommands(
    {
      contextMenu() {
        const entry = at(page);
        if (entry) {
          showEntryMenuBelow(entry, () =>
            scroller.current?.querySelector(`[data-index="${page}"] img`),
          );
        }
      },
      fullScreen: fullScreenPages,
      next: () => turn(1),
      previous: () => turn(-1),
      rename() {
        const entry = at(page);
        if (entry) {
          rename(entry);
        }
      },
      slideshow: () => setSlideshow(!slideshow),
    },
    { fallback: true },
  );
  const ref = useMemo(
    () => mergeRefs(fullScreenRef, idleRef, commands),
    [fullScreenRef, idleRef, commands],
  );
  const scrollerRef = useMemo(() => mergeRefs(attach, wheel), [attach, wheel]);
  // While focus is inside, turning pages is announced, since nothing focused moves to say so.
  const [focused, setFocused] = useState(false);
  return (
    // Notes when focus comes and goes inside, to announce turning pages only then.
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <section
      ref={ref}
      aria-label="Reader"
      className="group fullscreen:bg-black fullscreen:fixed relative flex min-h-0 flex-1 flex-col data-idle:cursor-none data-idle:**:cursor-none"
      data-keys="viewerFocus"
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setFocused(false);
        }
      }}
    >
      {/* Focusable so it scrolls with the keys; double-clicking goes full screen, as the
          viewer does. */}
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <section
        ref={scrollerRef}
        className="relative min-h-0 flex-1 scrollbar-gutter-stable overflow-auto focus-visible:outline-none"
        aria-label="Pages"
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        tabIndex={0}
        onDoubleClick={fullScreenPages}
        onKeyDown={scrollWithKey}
      >
        <ViewerAnnouncement
          focused={focused}
          playing={playing}
          entry={at(page) ?? null}
          index={page}
          count={count}
        />
        <div className="relative w-full" style={{ height: size }}>
          {items.map((item) => {
            const entry = at(item.index);
            return (
              // oxlint-disable-next-line jsx-a11y/no-static-element-interactions
              <div
                key={item.key}
                ref={virtualizer.measureElement}
                data-index={item.index}
                className="absolute top-0 left-0 w-full"
                style={{ transform: `translateY(${item.start - shift}px)` }}
                onContextMenu={(event) => entry && showEntryMenu(event, entry)}
              >
                <div className="mx-auto" style={{ maxWidth: width }}>
                  {/* A page not read yet holds its place until it is. */}
                  {entry ? <Page entry={entry} /> : <Placeholder shape="page" />}
                </div>
              </div>
            );
          })}
        </div>
      </section>
      <FloatingControls position="top">
        <ViewerToolbar
          item="page"
          index={page}
          count={count}
          fullScreen={fullScreen}
          onFullScreen={fullScreenPages}
        />
      </FloatingControls>
    </section>
  );
}
