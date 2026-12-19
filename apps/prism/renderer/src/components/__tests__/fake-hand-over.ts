import type { AppAPI, HandOverActivity, HandOverStart } from '@prism/shared';
import { vi } from 'vitest';

/**
 * A fake `HandOverAPI` for component tests: starting either way answers `answer`, and `emit`
 * tells the window how a hand-over is going, as main does.
 */
export function fakeHandOver(answer?: HandOverStart) {
  const listeners = new Set<(activity: HandOverActivity) => void>();
  const api = {
    activity: vi.fn<AppAPI['handOver']['activity']>(() => Promise.resolve(null)),
    onActivity: vi.fn<AppAPI['handOver']['onActivity']>((listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    startFromHost: vi.fn<AppAPI['handOver']['startFromHost']>(() =>
      Promise.resolve(answer ?? { kind: 'started' }),
    ),
    startToHost: vi.fn<AppAPI['handOver']['startToHost']>(() =>
      Promise.resolve(answer ?? { kind: 'started' }),
    ),
  };
  function emit(activity: HandOverActivity) {
    for (const listener of listeners) {
      listener(activity);
    }
  }
  return Object.assign(api, { emit });
}
