import type { AppAPI, FrameTVPlace, FrameTVStartResult, FrameTVStatus } from '@prism/shared';
import { vi } from 'vitest';

/**
 * A fake `FrameTVAPI` for component tests: it finds `found`, starting answers `answer` and shows as
 * started if it did, and `emit` tells the window how the slideshow is going, as main does.
 */
export function fakeFrameTV({
  answer = { kind: 'started' },
  found = [],
}: { answer?: FrameTVStartResult; found?: FrameTVPlace[] } = {}) {
  const listeners = new Set<(status: FrameTVStatus) => void>();
  let status: FrameTVStatus = { kind: 'off', lastTV: null };
  function emit(next: FrameTVStatus) {
    status = next;
    for (const listener of listeners) {
      listener(next);
    }
  }
  const api = {
    find: vi.fn<AppAPI['frameTV']['find']>(() => Promise.resolve(found)),
    onStatusChange: vi.fn<AppAPI['frameTV']['onStatusChange']>((listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    start: vi.fn<AppAPI['frameTV']['start']>(({ folderName, intervalMinutes, tv }) => {
      if (answer.kind === 'started') {
        emit({ folderName, intervalMinutes, kind: 'on', problem: null, shownPhoto: null, tv });
      }
      return Promise.resolve(answer);
    }),
    status: vi.fn<AppAPI['frameTV']['status']>(() => Promise.resolve(status)),
    stop: vi.fn<AppAPI['frameTV']['stop']>(() => {
      emit({ kind: 'off', lastTV: status.kind === 'on' ? status.tv : status.lastTV });
      return Promise.resolve();
    }),
  };
  return Object.assign(api, { emit });
}
