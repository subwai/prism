import {
  emulateReducedMotion,
  renderApp,
  renderInLibrary,
  skippableTimers,
} from '#components/__tests__/render';
import { Pages } from '#components/gallery/reader/pages';
import { SLIDE_MS } from '#components/viewer/use-slideshow-timer';
import { fakeAPI } from '#data/__tests__/fixtures';
import type { ReaderFit } from '#data/entries';
import { folderSpec } from '#data/urls';
import { useLibrary } from '#hooks/use-library';
import type { PhotoEntry } from '@prism/shared';
import { Suspense, use, useState } from 'react';
import { beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { userEvent } from 'vitest/browser';

/** A landscape photo, much shorter than the portrait page the reader expects until it loads. */
async function landscape() {
  const canvas = new OffscreenCanvas(500, 200);
  const context = canvas.getContext('2d');
  if (context) {
    context.fillStyle = 'steelblue';
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  return URL.createObjectURL(await canvas.convertToBlob());
}

const entries: PhotoEntry[] = Array.from({ length: 10 }, (_entry, index) => ({
  id: `page-${index}.png`,
  kind: 'image',
  name: `page-${index}.png`,
  parentId: '.',
}));

/** Takes no note of the page at the top. */
const ignorePage = () => null;

/** The reader's pages of the root's photos, once their view has opened. */
function RootPages({
  initialFit = 'width',
  onPage = ignorePage,
}: {
  initialFit?: ReaderFit;
  onPage?: (page: number) => void;
}) {
  const library = useLibrary();
  const view = use(library.view({ ...folderSpec('.'), show: 'images' }));
  const [fit, setFit] = useState<ReaderFit>(initialFit);
  return <Pages view={view} fit={fit} onFitChange={setFit} onPage={onPage} />;
}

/** `RootPages` in a box with no size at first, sized a frame later. */
function GrowingPages({ onPage }: { onPage: (page: number) => void }) {
  const [size, setSize] = useState(0);
  return (
    <div
      ref={() => {
        const frame = requestAnimationFrame(() => setSize(600));
        return () => cancelAnimationFrame(frame);
      }}
      className="flex flex-col"
      style={{ height: size, width: size }}
    >
      <RootPages initialFit="screen" onPage={onPage} />
    </div>
  );
}

/** The rendered pages with space between them and the next, as `index: pixels`. */
function gaps(reader: Element) {
  const pages = [...reader.querySelectorAll<HTMLElement>('[data-index]')].toSorted(
    (above, below) => Number(above.dataset.index) - Number(below.dataset.index),
  );
  return pages.flatMap((page, at) => {
    const { bottom } = page.getBoundingClientRect();
    const gap = Math.round((pages[at + 1]?.getBoundingClientRect().top ?? bottom) - bottom);
    return gap === 0 ? [] : [`${page.dataset.index}: ${gap}`];
  });
}

test('pages that come into view while turning sit right below each other', async () => {
  const few = entries.slice(0, 3);
  const api = fakeAPI(few);
  api.getOriginalURL.mockResolvedValue(await landscape());
  const { library, screen } = await renderInLibrary(
    <Suspense>
      <RootPages initialFit="width" />
    </Suspense>,
    { api },
  );
  // Every photo already read, so pages that come into view while turning show at their size.
  await Promise.all(
    few.map(async (entry) => {
      const release = library.markEntryOnScreen(entry.id);
      await library.queries.fetchQuery(library.originalQuery(entry));
      release();
    }),
  );
  const reader = screen.getByRole('region', { name: 'Pages' });
  await expect.element(reader).toHaveFocus();
  const counter = screen.getByText(/^\d+ \/ 3$/u);
  for (let page = 2; page <= few.length; page += 1) {
    await userEvent.keyboard('{ArrowRight}');
    await expect.element(counter).toHaveTextContent(`${page} / 3`);
    await expect.poll(() => gaps(reader.element())).toEqual([]);
  }
});

/**
 * Has every animation frame come `lateBy` milliseconds late for the rest of the test, as on a
 * busy machine, where a page turn's steps come further apart than TanStack Virtual's 150 ms
 * wait for a scroll to end.
 */
function lateFrames(lateBy: number) {
  const requestFrame = globalThis.requestAnimationFrame.bind(globalThis);
  const cancelFrame = globalThis.cancelAnimationFrame.bind(globalThis);
  const cancelled = new Set<number>();
  // Below zero, where the browser's own frames never are, so cancelling one of those, asked for
  // before this, still cancels it, and never one of these by mistake.
  let lastId = 0;
  const request = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
    lastId -= 1;
    const id = lastId;
    setTimeout(() => {
      requestFrame((now) => {
        if (!cancelled.has(id)) {
          callback(now);
        }
      });
    }, lateBy);
    return id;
  });
  const cancel = vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation((id) => {
    if (id < 0) {
      cancelled.add(id);
    } else {
      cancelFrame(id);
    }
  });
  onTestFinished(() => {
    request.mockRestore();
    cancel.mockRestore();
  });
}

test('a page turn shows the page it lands on, even when its frames come late', async () => {
  const pages = entries.slice(0, 3);
  const api = fakeAPI(pages);
  api.getOriginalURL.mockResolvedValue(await landscape());
  const onPage = vi.fn<(page: number) => void>();
  const { screen } = await renderInLibrary(
    <Suspense>
      <RootPages initialFit="width" onPage={onPage} />
    </Suspense>,
    { api },
  );
  const reader = screen.getByRole('region', { name: 'Pages' });
  await expect.element(reader).toHaveFocus();
  await expect.element(reader.getByRole('img', { name: 'page-1.png' })).toBeInTheDocument();
  const counter = screen.getByText(/^\d+ \/ 3$/u);
  await expect.element(counter).toHaveTextContent('1 / 3');
  await userEvent.keyboard('{ArrowRight}');
  await expect.element(counter).toHaveTextContent('2 / 3');
  // Just past TanStack Virtual's 150 ms scroll-end wait.
  lateFrames(180);
  // The last page can't reach the top, so this turn only scrolls to the end, and the pages on
  // screen stay the same.
  await userEvent.keyboard('{ArrowRight}');
  const scroller = reader.element() as HTMLElement;
  await expect.poll(() => scroller.scrollTop).toBe(scroller.scrollHeight - scroller.clientHeight);
  await expect.element(counter).toHaveTextContent('3 / 3');
  expect(onPage).toHaveBeenLastCalledWith(2);
});

/** `RootPages` whose container width the test sets with `setWidth`, as resizing the window does. */
function ResizablePages({ onReady }: { onReady: (setWidth: (width: number) => void) => void }) {
  const [width, setWidth] = useState(800);
  onReady(setWidth);
  return (
    <div className="flex h-full flex-col" style={{ width }}>
      <RootPages initialFit="width" />
    </div>
  );
}

test('a page turn lands even if the reader changes width while it scrolls', async () => {
  const api = fakeAPI(entries);
  api.getOriginalURL.mockResolvedValue(await landscape());
  // How to set the reader's width, once its pages render.
  const resize: { to?: (width: number) => void } = {};
  const { screen } = await renderInLibrary(
    <Suspense>
      <ResizablePages
        onReady={(setWidth) => {
          resize.to = setWidth;
        }}
      />
    </Suspense>,
    { api },
  );
  const reader = screen.getByRole('region', { name: 'Pages' });
  await expect.element(reader).toHaveFocus();
  const counter = screen.getByText(/^\d+ \/ 10$/u);
  await expect.element(counter).toHaveTextContent('1 / 10');
  await userEvent.keyboard('{ArrowRight}');
  // While the turn still scrolls, as the window settling its width on a busy machine does.
  resize.to?.(700);
  await expect.element(counter).toHaveTextContent('2 / 10');
  await expect.poll(() => belowTop(reader.element() as HTMLElement, 1)).toBe(0);
});

test('pages laid out before the reader has a size open on the first page', async () => {
  const api = fakeAPI(entries);
  api.getOriginalURL.mockResolvedValue(await landscape());
  const onPage = vi.fn<(page: number) => void>();
  const { screen } = await renderInLibrary(
    <Suspense>
      <GrowingPages onPage={onPage} />
    </Suspense>,
    { api },
  );
  const reader = screen.getByRole('region', { name: 'Pages' });
  await expect.element(reader.getByRole('img', { name: 'page-0.png' })).toBeVisible();
  // With no height to scroll, every page fits, which is not the same as being at the last.
  expect(new Set(onPage.mock.calls.map(([page]) => page))).toEqual(new Set([0]));
  expect((reader.element() as HTMLElement).scrollTop).toBe(0);
});

async function openReader() {
  const { screen } = await renderApp();
  await screen.getByRole('button', { name: 'Reader view' }).click();
  const reader = screen.getByRole('region', { name: 'Pages' });
  await expect.element(reader.getByRole('img', { name: 'small.jpg' })).toBeInTheDocument();
  return { reader: reader.element() as HTMLElement, screen };
}

/** How far the reader has scrolled, and where page `index` starts in it. */
function readerScroll(reader: HTMLElement, index: number) {
  return {
    start:
      (reader.querySelector(`[data-index="${index}"]`)?.getBoundingClientRect().top ?? Number.NaN) -
      reader.getBoundingClientRect().top +
      reader.scrollTop,
    top: reader.scrollTop,
  };
}

/** Where page `index` sits below the top of the reader, to the nearest pixel. */
function belowTop(reader: HTMLElement, index: number) {
  const { start, top } = readerScroll(reader, index);
  return Math.round(start - top);
}

describe('the reader', () => {
  beforeEach(async () => {
    // Smooth-scroll page turns are covered in the unit/reader tests above; reduced motion avoids
    // waiting 250 ms per page turn in the full-app integration checks below.
    await emulateReducedMotion();
  });

  test('shows the photos, and Left and Right turn its pages', async () => {
    const { reader, screen } = await openReader();
    // Photos only, with nothing to select: no videos, folders or options.
    await expect
      .poll(() =>
        [...reader.querySelectorAll('img:not([alt=""])')].map((image) => image.getAttribute('alt')),
      )
      .toEqual(['landscape.jpg', 'portrait.jpg', 'small.jpg']);
    expect(reader.querySelectorAll('[role=option], [aria-selected]')).toHaveLength(0);
    // The page width slider is replaced by the fit controls in the floating toolbar.
    expect(screen.getByRole('slider', { name: 'Page width' }).query()).toBeNull();
    await expect.element(screen.getByRole('button', { name: 'Fit to screen' })).toBeVisible();
    // It takes focus from the view switch, which went with the grid, so the keys work at once.
    await expect.element(reader).toHaveFocus();

    await userEvent.keyboard('{ArrowRight}');
    await expect.poll(() => belowTop(reader, 1)).toBe(0);
    await expect.element(screen.getByText('portrait.jpg', { exact: true })).toBeVisible();
    await userEvent.keyboard('{ArrowLeft}');
    await expect.poll(() => readerScroll(reader, 0).top).toBe(0);

    // Down scrolls a little, as it does in a browser, rather than turning the page.
    await userEvent.keyboard('{ArrowDown}');
    await expect.poll(() => readerScroll(reader, 1).top).toBeGreaterThan(0);
    const { start, top } = readerScroll(reader, 1);
    expect(top).toBeLessThan(start);
  });

  test('a slideshow turns a page at a time', async () => {
    const { reader, screen } = await openReader();
    skippableTimers();
    await screen.getByRole('button', { name: 'Start slideshow' }).click();
    await vi.advanceTimersByTimeAsync(SLIDE_MS);
    await expect.poll(() => belowTop(reader, 1)).toBe(0);
    await screen.getByRole('button', { name: 'Pause slideshow' }).click();
    await expect.element(screen.getByRole('button', { name: 'Start slideshow' })).toBeVisible();
  });
});
