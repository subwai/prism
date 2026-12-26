import { startSnapBack } from '#components/gallery/reader/zoom-transition';
import type { ReactZoomPanPinchContentRef } from 'react-zoom-pan-pinch';
import { afterEach, expect, test, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('startSnapBack never overshoots past the starting scale when rAF time trails performance.now', () => {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.stubGlobal(
    'DOMRect',
    class {
      constructor(
        readonly left: number,
        readonly top: number,
        readonly width: number,
        readonly height: number,
      ) {}
    },
  );
  vi.stubGlobal('getComputedStyle', () => ({ objectFit: 'contain' }));
  // Simulate performance.now() being 12 ms ahead of the upcoming VSync timestamp.
  vi.spyOn(performance, 'now').mockReturnValue(1012);

  const scales: number[] = [];
  const setTransform = vi.fn((_left: number, _top: number, scale: number, duration: number) => {
    if (duration === 0) {
      scales.push(scale);
    }
    return Promise.resolve();
  });

  const wrapper = {
    getBoundingClientRect: () => ({ height: 600, left: 0, top: 0, width: 800 }),
  } as unknown as HTMLDivElement;
  const contentImg = { offsetWidth: 400 } as unknown as HTMLImageElement;
  const content = { querySelector: () => contentImg } as unknown as HTMLDivElement;
  const target = {
    getBoundingClientRect: () => ({ height: 600, left: 200, top: 0, width: 400 }),
    naturalHeight: 600,
    naturalWidth: 400,
  } as unknown as HTMLImageElement;

  const controls = {
    centerView: vi.fn(() => Promise.resolve()),
    instance: {
      contentComponent: content,
      state: { positionX: 0, positionY: 0, scale: 2 },
      wrapperComponent: wrapper,
    },
    setTransform,
  } as unknown as ReactZoomPanPinchContentRef;

  const onDone = vi.fn();
  startSnapBack({
    controls,
    durationMs: 240,
    getTarget: () => target,
    onDone,
    onTargetLost: vi.fn(),
  });

  // Step through VSync timestamps starting earlier than performance.now() (1000 < 1012).
  for (const timestamp of [1000, 1060, 1120, 1240]) {
    frames.shift()?.(timestamp);
  }

  expect(onDone).toHaveBeenCalledTimes(1);
  expect(scales[0]).toBe(2);
  expect(scales.at(-1)).toBe(1);
  for (let index = 1; index < scales.length; index += 1) {
    expect(scales[index]).toBeLessThanOrEqual(scales[index - 1] ?? 0);
  }
});
