import type { HostAppAPI, UpdateNotice } from '@prism/host-ipc';
import { vi } from 'vitest';

/** Creates a controllable fake `updates` bridge for Prism Host component tests. */
export function createFakeHostUpdates() {
  const noticeListeners = new Set<(notice: UpdateNotice) => void>();
  const readyListeners = new Set<() => void>();
  let ready = false;

  const updates: HostAppAPI['updates'] = {
    defer: vi.fn(() => Promise.resolve()),
    install: vi.fn(() => Promise.resolve()),
    onNotice: (listener) => {
      noticeListeners.add(listener);
      return () => {
        noticeListeners.delete(listener);
      };
    },
    onReady: (listener) => {
      readyListeners.add(listener);
      if (ready) {
        listener();
      }
      return () => {
        readyListeners.delete(listener);
      };
    },
  };

  return {
    sendUpdateNotice(notice: UpdateNotice): void {
      for (const listener of noticeListeners) {
        listener(notice);
      }
    },
    sendUpdateReady(): void {
      ready = true;
      for (const listener of readyListeners) {
        listener();
      }
    },
    updates,
  };
}
