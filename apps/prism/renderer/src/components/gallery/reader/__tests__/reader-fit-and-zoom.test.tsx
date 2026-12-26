import { emulateReducedMotion, renderInLibrary } from '#components/__tests__/render';
import { Pages } from '#components/gallery/reader/pages';
import { fakeAPI } from '#data/__tests__/fixtures';
import type { ReaderFit } from '#data/entries';
import { folderSpec } from '#data/urls';
import { useLibrary } from '#hooks/use-library';
import type { PhotoEntry } from '@prism/shared';
import { Suspense, use, useState } from 'react';
import { expect, test } from 'vitest';
import { userEvent } from 'vitest/browser';

async function solidImage(width: number, height: number, color = 'steelblue') {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d');
  if (context) {
    context.fillStyle = color;
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  return URL.createObjectURL(await canvas.convertToBlob());
}

const entries: PhotoEntry[] = Array.from({ length: 4 }, (_entry, index) => ({
  id: `page-${index}.png`,
  kind: 'image',
  name: `page-${index}.png`,
  parentId: '.',
}));

function ignorePage() {
  // Nothing to note.
}

function FitPages({ initialFit = 'screen' }: { initialFit?: ReaderFit }) {
  const library = useLibrary();
  const view = use(library.view({ ...folderSpec('.'), show: 'images' }));
  const [fit, setFit] = useState<ReaderFit>(initialFit);
  return <Pages view={view} fit={fit} onFitChange={setFit} onPage={ignorePage} />;
}

/** Where page `index` sits below the top of the reader, to the nearest pixel. */
function belowTop(reader: HTMLElement, index: number) {
  const start =
    (reader.querySelector(`[data-index="${index}"]`)?.getBoundingClientRect().top ?? Number.NaN) -
    reader.getBoundingClientRect().top +
    reader.scrollTop;
  return Math.round(start - reader.scrollTop);
}

test('fit modes size pages to the screen, width, or height', async () => {
  const api = fakeAPI(entries.slice(0, 3));
  // 4:1 panorama overflows horizontally when fitted to height in a 600x500 viewport.
  api.getOriginalURL.mockResolvedValue(await solidImage(1600, 400));
  const { screen } = await renderInLibrary(
    <div className="flex h-[500px] w-[600px] flex-col">
      <Suspense>
        <FitPages initialFit="screen" />
      </Suspense>
    </div>,
    { api },
  );
  const reader = screen.getByRole('region', { name: 'Pages' });
  const scroller = reader.element() as HTMLElement;
  const firstImage = () => reader.getByRole('img', { name: 'page-0.png' }).element();
  await expect.element(reader.getByRole('img', { name: 'page-0.png' })).toBeVisible();

  // Fit to screen: each page fills one viewport slot without overflowing horizontally.
  await expect
    .poll(() => Math.round(firstImage().getBoundingClientRect().height))
    .toBe(scroller.clientHeight);
  expect(scroller.scrollWidth).toBe(scroller.clientWidth);

  // Fit to width: fills available width and takes natural 4:1 height.
  await screen.getByRole('button', { name: 'Fit to width' }).click();
  await expect
    .poll(() => Math.round(firstImage().getBoundingClientRect().width))
    .toBe(scroller.clientWidth);
  await expect
    .poll(() => Math.round(firstImage().getBoundingClientRect().height))
    .toBe(Math.round(scroller.clientWidth / 4));

  // Fit to height: matches viewport height and lets wide photos scroll horizontally.
  await screen.getByRole('button', { name: 'Fit to height' }).click();
  await expect
    .poll(() => Math.round(firstImage().getBoundingClientRect().height))
    .toBe(scroller.clientHeight);
  await expect
    .poll(() => Math.round(firstImage().getBoundingClientRect().width))
    .toBe(scroller.clientHeight * 4);
  expect(scroller.scrollWidth).toBeGreaterThan(scroller.clientWidth);

  // Shift+P cycles back to Fit to screen and resets horizontal overflow.
  await reader.click();
  await userEvent.keyboard('{Shift>}p{/Shift}');
  await expect
    .element(screen.getByRole('button', { name: 'Fit to screen' }))
    .toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => scroller.scrollWidth).toBe(scroller.clientWidth);
});

test('zooming a page snaps back on wheel scroll, page turn, Escape, or Option-double-click', async () => {
  await emulateReducedMotion();
  const api = fakeAPI(entries);
  api.getOriginalURL.mockResolvedValue(await solidImage(1600, 400));
  const { screen } = await renderInLibrary(
    <div className="flex h-[500px] w-[600px] flex-col">
      <Suspense>
        <FitPages initialFit="screen" />
      </Suspense>
    </div>,
    { api },
  );
  const reader = screen.getByRole('region', { name: 'Pages' });
  const scroller = reader.element() as HTMLElement;
  await expect.element(reader.getByRole('img', { name: 'page-0.png' })).toBeVisible();
  await expect.element(reader).toHaveFocus();

  // Shift+F zooms in on the current page.
  await userEvent.keyboard('{Shift>}f{/Shift}');
  const zoomed = screen.getByRole('region', { name: 'Zoomed view of page-0.png' });
  await expect.element(zoomed).toBeVisible();
  await expect.element(screen.getByRole('button', { name: 'Fit to window' })).toBeVisible();

  // Regular wheel scroll snaps back and scrolls the reader.
  zoomed
    .element()
    .dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120 }));
  await expect.element(zoomed).not.toBeInTheDocument();
  await expect.poll(() => scroller.scrollTop).toBeGreaterThan(0);

  // Return to top, zoom with pinch (Ctrl+wheel), and verify ArrowRight snaps back and turns page.
  scroller.scrollTop = 0;
  await expect.poll(() => scroller.scrollTop).toBe(0);
  reader
    .getByRole('img', { name: 'page-0.png' })
    .element()
    .dispatchEvent(
      new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        clientX: 200,
        clientY: 200,
        ctrlKey: true,
        deltaY: -40,
      }),
    );
  await expect.element(zoomed).toBeVisible();
  await userEvent.keyboard('{ArrowRight}');
  await expect.element(zoomed).not.toBeInTheDocument();
  await expect.poll(() => belowTop(scroller, 1)).toBe(0);

  // Zoom page 1 with the toolbar button, then snap back with Escape.
  await screen.getByRole('button', { name: 'View at actual size' }).click();
  const zoomedSecond = screen.getByRole('region', { name: 'Zoomed view of page-1.png' });
  await expect.element(zoomedSecond).toBeVisible();
  await userEvent.keyboard('{Escape}');
  await expect.element(zoomedSecond).not.toBeInTheDocument();
  await expect.element(reader).toHaveFocus();

  // Option-double-click zooms in and Option-double-click again snaps back.
  await reader.getByRole('img', { name: 'page-1.png' }).dblClick({ modifiers: ['Alt'] });
  await expect.element(zoomedSecond).toBeVisible();
  await zoomedSecond.dblClick({ modifiers: ['Alt'] });
  await expect.element(zoomedSecond).not.toBeInTheDocument();
});

test('snap-back animates out while letting the reader keep scrolling right away', async () => {
  const api = fakeAPI(entries);
  api.getOriginalURL.mockResolvedValue(await solidImage(1600, 400));
  const { screen } = await renderInLibrary(
    <div className="flex h-[500px] w-[600px] flex-col">
      <Suspense>
        <FitPages initialFit="screen" />
      </Suspense>
    </div>,
    { api },
  );
  const reader = screen.getByRole('region', { name: 'Pages' });
  const scroller = reader.element() as HTMLElement;
  await expect.element(reader.getByRole('img', { name: 'page-0.png' })).toBeVisible();

  await userEvent.keyboard('{Shift>}f{/Shift}');
  const zoomed = screen.getByRole('region', { name: 'Zoomed view of page-0.png' });
  await expect.element(zoomed).toBeVisible();
  // The lifted reader page hides while zoomed so there is no double-image behind the blur.
  await expect
    .poll(() => {
      const row = scroller.querySelector('[data-index="0"]');
      return row ? getComputedStyle(row).visibility : null;
    })
    .toBe('hidden');

  // Triggering snap-back via wheel enters the closing animation immediately, returns focus,
  // lets events pass through, and restores the underlying page once it docks.
  zoomed
    .element()
    .dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120 }));
  await expect.element(zoomed).toHaveAttribute('data-closing');
  await expect.element(reader).toHaveFocus();
  await expect.element(screen.getByRole('button', { name: 'View at actual size' })).toBeVisible();
  await expect.poll(() => scroller.scrollTop).toBeGreaterThan(0);
  await expect.element(zoomed).not.toBeInTheDocument();
  await expect.element(reader.getByRole('img', { name: 'page-0.png' })).toBeVisible();
});

test('pinching a partially scrolled page starts at its on-screen position without jumping', async () => {
  const api = fakeAPI(entries);
  // Square image in a 600x500 viewport: painted height equals viewport height (500px).
  api.getOriginalURL.mockResolvedValue(await solidImage(1000, 1000));
  const { screen } = await renderInLibrary(
    <div className="flex h-[500px] w-[600px] flex-col">
      <Suspense>
        <FitPages initialFit="screen" />
      </Suspense>
    </div>,
    { api },
  );
  const reader = screen.getByRole('region', { name: 'Pages' });
  const scroller = reader.element() as HTMLElement;
  await expect.element(reader.getByRole('img', { name: 'page-0.png' })).toBeVisible();

  // Scroll page 0 halfway off the top so page 1 sits halfway down the viewport (top ≈ +250px).
  scroller.scrollTop = 250;
  await expect.element(reader.getByRole('img', { name: 'page-1.png' })).toBeVisible();
  const page1Rect = reader
    .getByRole('img', { name: 'page-1.png' })
    .element()
    .getBoundingClientRect();
  const scrollerRect = scroller.getBoundingClientRect();
  expect(Math.round(page1Rect.top - scrollerRect.top)).toBe(250);

  // Pinch on the visible half of page 1.
  reader
    .getByRole('img', { name: 'page-1.png' })
    .element()
    .dispatchEvent(
      new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        clientX: scrollerRect.left + 300,
        clientY: scrollerRect.top + 350,
        ctrlKey: true,
        deltaY: -10,
      }),
    );

  const zoomed = screen.getByRole('region', { name: 'Zoomed view of page-1.png' });
  const zoomedImg = zoomed.getByRole('img', { name: 'page-1.png' });
  await expect.element(zoomedImg).toBeVisible();

  // The zoomed image stays near page 1's scrolled position (~240px below top) rather than
  // teleporting to 0px to fill the viewer, even as subsequent pinch events arrive.
  const firstTop = zoomedImg.element().getBoundingClientRect().top - scrollerRect.top;
  expect(firstTop).toBeGreaterThan(180);

  zoomedImg.element().dispatchEvent(
    new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      clientX: scrollerRect.left + 300,
      clientY: scrollerRect.top + 350,
      ctrlKey: true,
      deltaY: -10,
    }),
  );
  const secondTop = zoomedImg.element().getBoundingClientRect().top - scrollerRect.top;
  expect(secondTop).toBeGreaterThan(150);

  // Pinching back out to 1× stays centred horizontally (never snapping to the left edge) and
  // cleanly snaps back to the reader.
  zoomedImg.element().dispatchEvent(
    new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      clientX: scrollerRect.left + 300,
      clientY: scrollerRect.top + 350,
      ctrlKey: true,
      deltaY: 400,
    }),
  );
  const zoomedOutLeft = zoomedImg.element().getBoundingClientRect().left - scrollerRect.left;
  expect(zoomedOutLeft).toBeGreaterThan(20);
  await expect.element(zoomed).not.toBeInTheDocument();
});
