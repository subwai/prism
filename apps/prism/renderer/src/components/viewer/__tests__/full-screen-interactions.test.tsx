import { fakeFolder } from '#components/__tests__/fake-folder';
import { renderApp, skippableTimers } from '#components/__tests__/render';
import { viewer } from '#components/viewer/__tests__/open-photo';
import { IDLE_MS } from '#components/viewer/use-idle-pointer';
import { beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { commands, userEvent } from 'vitest/browser';

const PIXEL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

// Three photos so the reader is tall enough for page 1 to scroll all the way to the top.
const SMALL_PHOTOS = [
  { color: '#2a5d9f', height: 400, name: 'first.jpg', url: PIXEL, width: 600 },
  { color: '#8a6d2f', height: 400, name: 'second.jpg', url: PIXEL, width: 600 },
  { color: '#3f8a4f', height: 400, name: 'third.jpg', url: PIXEL, width: 600 },
];

/** Runs view transitions and fades immediately so tests check state without animation waits. */
function skipAnimations() {
  const style = document.createElement('style');
  style.textContent = '*, *::before, *::after { transition-duration: 0s !important; }';
  document.head.append(style);
  const transition = vi.spyOn(document, 'startViewTransition').mockImplementation((options) => {
    const update = typeof options === 'function' ? options : options?.update;
    const ready = Promise.resolve(update?.());
    return {
      finished: ready,
      ready,
      skipTransition: () => null,
      types: new Set(),
      updateCallbackDone: ready,
    } as unknown as ViewTransition;
  });
  onTestFinished(() => {
    transition.mockRestore();
    style.remove();
  });
}

/** How far page `index` of the reader sits below the reader's top, to the nearest pixel. */
function pageOffsetFromTop(reader: Element, index: number) {
  const item = reader.querySelector(`[data-index="${index}"]`);
  if (!item) {
    return Number.NaN;
  }
  return Math.round(item.getBoundingClientRect().top - reader.getBoundingClientRect().top);
}

async function openSmallPhoto() {
  const app = await renderApp({ api: fakeFolder(SMALL_PHOTOS) });
  await app.screen.getByRole('option', { name: 'first.jpg' }).click();
  await userEvent.keyboard('[Space]');
  await expect.element(viewer(app.screen).getByRole('img', { name: 'first.jpg' })).toBeVisible();
  return app;
}

beforeEach(() => {
  skipAnimations();
});

describe('full screen interactions', () => {
  test('the toolbar button goes full screen, and Escape leaves the preview open and browsable', async () => {
    const { screen } = await openSmallPhoto();
    const region = viewer(screen);
    await screen.getByRole('button', { name: 'Full screen' }).click();
    await expect.element(region).toHaveAttribute('data-full-screen');

    await userEvent.keyboard('{Escape}');
    await expect.element(region).not.toHaveAttribute('data-full-screen');
    await expect.element(screen.getByRole('dialog')).toBeVisible();

    // Focus returns to the viewer, so arrow keys keep browsing.
    await userEvent.keyboard('{ArrowRight}');
    await expect.element(region.getByRole('img', { name: 'second.jpg' })).toBeVisible();
  });

  test('double-clicking the photo goes full screen, and again comes back', async () => {
    const { screen } = await openSmallPhoto();
    const region = viewer(screen);
    const photo = region.getByRole('img', { name: 'first.jpg' });

    await photo.dblClick({ force: true });
    await expect.element(region).toHaveAttribute('data-full-screen');

    await photo.dblClick({ force: true });
    await expect.element(region).not.toHaveAttribute('data-full-screen');
  });

  test('in full screen, the controls and pointer hide while the pointer rests', async () => {
    const { screen } = await openSmallPhoto();
    const region = viewer(screen);
    const controls = screen.getByRole('group', { name: 'Photo controls' });
    const opacity = () => getComputedStyle(controls.element()).opacity;
    const isIdle = () => Object.hasOwn((region.element() as HTMLElement).dataset, 'idle');

    skippableTimers();
    await screen.getByRole('button', { name: 'Full screen' }).click();
    await expect.element(region).toHaveAttribute('data-full-screen');

    await commands.mouse([{ move: { left: 200, top: 200 } }]);
    await expect.poll(opacity).toBe('1');
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    await expect.poll(isIdle).toBe(true);
    await expect.poll(opacity).toBe('0');
    expect(getComputedStyle(region.element()).cursor).toBe('none');

    await commands.mouse([{ move: { left: 240, top: 220 } }]);
    await expect.poll(isIdle).toBe(false);
    await expect.poll(opacity).toBe('1');

    // Resting on a toolbar keeps it and the pointer visible.
    await userEvent.hover(controls);
    await vi.advanceTimersByTimeAsync(IDLE_MS + 500);
    expect(isIdle()).toBe(false);

    await userEvent.keyboard('{Escape}');
    await expect.element(region).not.toHaveAttribute('data-full-screen');
  });

  test('double-clicking a reader page goes full screen, where arrow keys turn pages', async () => {
    const { screen } = await renderApp({ api: fakeFolder(SMALL_PHOTOS) });
    await screen.getByRole('button', { name: 'Reader view' }).click();
    const reader = screen.getByRole('region', { name: 'Reader' });
    const pages = screen.getByRole('region', { name: 'Pages' });
    const page = pages.getByRole('img', { name: 'first.jpg' });
    await expect.element(page).toBeVisible();

    await page.dblClick();
    await expect.element(reader).toHaveAttribute('data-full-screen');

    await userEvent.keyboard('{ArrowRight}');
    await expect.poll(() => pageOffsetFromTop(pages.element(), 1)).toBe(0);

    await userEvent.keyboard('{Escape}');
    await expect.element(reader).not.toHaveAttribute('data-full-screen');
  });

  test('in full screen reader, Escape exits zoom before leaving full screen', async () => {
    const { screen } = await renderApp({ api: fakeFolder(SMALL_PHOTOS) });
    await screen.getByRole('button', { name: 'Reader view' }).click();
    const reader = screen.getByRole('region', { name: 'Reader' });
    const pages = screen.getByRole('region', { name: 'Pages' });
    const page = pages.getByRole('img', { name: 'first.jpg' });
    await expect.element(page).toBeVisible();

    await page.dblClick();
    await expect.element(reader).toHaveAttribute('data-full-screen');

    await userEvent.keyboard('{Shift>}f{/Shift}');
    const zoomed = screen.getByRole('region', { name: 'Zoomed view of first.jpg' });
    await expect.element(zoomed).toBeVisible();

    // First Escape snaps back from zoom while keeping full screen.
    await userEvent.keyboard('{Escape}');
    await expect.element(zoomed).not.toBeInTheDocument();
    await expect.element(reader).toHaveAttribute('data-full-screen');

    // Second Escape leaves full screen.
    await userEvent.keyboard('{Escape}');
    await expect.element(reader).not.toHaveAttribute('data-full-screen');
  });
});
