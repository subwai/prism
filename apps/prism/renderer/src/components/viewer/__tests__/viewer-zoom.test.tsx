import { skippableTimers } from '#components/__tests__/render';
import {
  renderPhotoViewer,
  type Screen,
  viewer,
  zoomOf,
} from '#components/viewer/__tests__/open-photo';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { userEvent } from 'vitest/browser';

const toggle = (screen: Screen) =>
  screen.getByRole('button', { name: /actual size|fit to window/iu });

describe('photo viewer zoom', () => {
  test('opens a large photo fitted to the window', async () => {
    const { screen } = await renderPhotoViewer('landscape.jpg');
    const zoom = zoomOf(screen);
    expect(zoom.scale).toBeCloseTo(1);
    expect(zoom.actual).toBeGreaterThan(1);
    await expect.element(toggle(screen)).toHaveAccessibleName('View at actual size');
  });

  test('Option-double-clicking switches between fit and actual size', async () => {
    const { screen } = await renderPhotoViewer('landscape.jpg');
    const { actual } = zoomOf(screen);
    const photo = viewer(screen).getByRole('img', { name: 'landscape.jpg' });
    await userEvent.keyboard('{Alt>}');
    // The zoom library turns off pointer events on the photo, so the double-click lands on its
    // frame, as the mouse's does.
    await userEvent.dblClick(photo, { force: true });
    await expect.poll(() => zoomOf(screen).scale).toBeCloseTo(actual, 1);
    // The viewer toggles from where it last came to rest, so let the zoom finish first.
    await expect.element(toggle(screen)).toHaveAccessibleName('Fit to window');
    await userEvent.dblClick(photo, { force: true });
    await expect.poll(() => zoomOf(screen).scale).toBeCloseTo(1);
    await userEvent.keyboard('{/Alt}');
  });

  test('Option-double-clicking stays at actual size when frames come late', async () => {
    const { screen } = await renderPhotoViewer('landscape.jpg');
    const { actual } = zoomOf(screen);
    const photo = viewer(screen).getByRole('img', { name: 'landscape.jpg' });
    // As on a busy machine, each frame comes after the zoom library's timer for the end of the
    // zoom, which then still sees the photo fitted.
    skippableTimers();
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
      setTimeout(() => callback(performance.now()), 500),
    );
    vi.stubGlobal('cancelAnimationFrame', clearTimeout);
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    await userEvent.keyboard('{Alt>}');
    await userEvent.dblClick(photo, { force: true });
    await userEvent.keyboard('{/Alt}');
    await vi.advanceTimersByTimeAsync(1100);
    await expect.poll(() => zoomOf(screen).scale).toBeCloseTo(actual, 1);
    await expect.element(toggle(screen)).toHaveAccessibleName('Fit to window');
  });

  test('zooming in before the photo is first laid out goes to actual size and stays there', async () => {
    // The zoom library lays the photo out once an observer reports its size. Holding that back, until
    // the zoom is under way, is what zooming in within the photo's first frame does.
    const reports: (() => void)[] = [];
    let isHeldBack = true;
    vi.stubGlobal(
      'ResizeObserver',
      class extends ResizeObserver {
        constructor(report: ResizeObserverCallback) {
          super((entries, observer) => {
            if (isHeldBack) {
              reports.push(() => report(entries, observer));
            } else {
              report(entries, observer);
            }
          });
        }
      },
    );
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const { screen } = await renderPhotoViewer('landscape.jpg');
    const { actual } = zoomOf(screen);
    await userEvent.keyboard('{Shift>}F{/Shift}');
    isHeldBack = false;
    for (const report of reports) {
      report();
    }
    for (let frame = 0; frame < 5; frame += 1) {
      expect(zoomOf(screen).scale).toBeCloseTo(actual, 1);
      await new Promise(requestAnimationFrame);
    }
  });

  test('Shift-F shows actual size, and the next photo opens at actual size too', async () => {
    const { screen } = await renderPhotoViewer('landscape.jpg');
    await userEvent.keyboard('{Shift>}F{/Shift}');
    const { actual } = zoomOf(screen);
    await expect.poll(() => zoomOf(screen).scale).toBeCloseTo(actual, 1);

    await userEvent.keyboard('{ArrowRight}');
    await expect.element(viewer(screen).getByRole('img', { name: 'portrait.jpg' })).toBeVisible();
    const next = zoomOf(screen);
    expect(next.scale).toBeCloseTo(next.actual, 1);

    await expect.element(toggle(screen)).toHaveAccessibleName('Fit to window');
    await userEvent.keyboard('{Shift>}F{/Shift}');
    await expect.poll(() => zoomOf(screen).scale).toBeCloseTo(1);
  });
});
