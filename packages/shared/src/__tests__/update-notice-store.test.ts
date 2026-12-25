import type { UpdateNotice } from '#api';
import {
  createUpdateNoticeStore,
  UPDATE_NOTICE_SHOWN_FOR_MS,
  type UpdateNoticeSource,
} from '#update-notice-store';
import { afterEach, describe, expect, test, vi } from 'vitest';

afterEach(() => {
  vi.useRealTimers();
});

function fakeSource(options: { defer?: () => Promise<void> } = {}) {
  const noticeListeners = new Set<(notice: UpdateNotice) => void>();
  const readyListeners = new Set<() => void>();
  const source: UpdateNoticeSource = {
    defer: options.defer,
    onNotice: (listener) => {
      noticeListeners.add(listener);
      return () => noticeListeners.delete(listener);
    },
    onReady: (listener) => {
      readyListeners.add(listener);
      return () => readyListeners.delete(listener);
    },
  };
  return {
    sendNotice(notice: UpdateNotice) {
      for (const listener of noticeListeners) {
        listener(notice);
      }
    },
    sendReady() {
      for (const listener of readyListeners) {
        listener();
      }
    },
    source,
  };
}

describe('createUpdateNoticeStore', () => {
  test('auto-hides check notices after UPDATE_NOTICE_SHOWN_FOR_MS and resets the timer on new notices', () => {
    vi.useFakeTimers();
    const { sendNotice, source } = fakeSource();
    const store = createUpdateNoticeStore(() => source);
    const stop = store.notice.subscribe(() => null);

    const first: UpdateNotice = {
      message: 'You’re up to date: Prism 1.4.0 is the newest version.',
      warning: false,
    };
    sendNotice(first);
    expect(store.notice.current).toEqual(first);

    vi.advanceTimersByTime(UPDATE_NOTICE_SHOWN_FOR_MS - 1);
    expect(store.notice.current).toEqual(first);

    const second: UpdateNotice = {
      message: 'Couldn’t check for updates: offline',
      warning: true,
    };
    sendNotice(second);
    vi.advanceTimersByTime(UPDATE_NOTICE_SHOWN_FOR_MS - 1);
    expect(store.notice.current).toEqual(second);

    vi.advanceTimersByTime(1);
    expect(store.notice.current).toBeNull();
    stop();
  });

  test('clears the pending auto-hide timer on unsubscribe', () => {
    vi.useFakeTimers();
    const { sendNotice, source } = fakeSource();
    const store = createUpdateNoticeStore(() => source);
    const listener = vi.fn();
    const stop = store.notice.subscribe(listener);

    const notice: UpdateNotice = { message: 'Checking for updates…', warning: false };
    sendNotice(notice);
    expect(vi.getTimerCount()).toBe(1);
    expect(listener).toHaveBeenCalledTimes(1);

    stop();
    expect(vi.getTimerCount()).toBe(0);

    vi.advanceTimersByTime(UPDATE_NOTICE_SHOWN_FOR_MS * 2);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.notice.current).toEqual(notice);
  });

  test('keeps a downloaded update ready across time and independent of check notices', () => {
    vi.useFakeTimers();
    const { sendNotice, sendReady, source } = fakeSource();
    const store = createUpdateNoticeStore(() => source);
    const stopNotice = store.notice.subscribe(() => null);
    const stopReady = store.ready.subscribe(() => null);

    sendReady();
    expect(store.ready.current).toBe(true);
    vi.advanceTimersByTime(60_000);
    expect(store.ready.current).toBe(true);

    sendNotice({ message: 'Couldn’t check for updates: offline', warning: true });
    expect(store.notice.current?.warning).toBe(true);
    expect(store.ready.current).toBe(true);

    vi.advanceTimersByTime(UPDATE_NOTICE_SHOWN_FOR_MS);
    expect(store.notice.current).toBeNull();
    expect(store.ready.current).toBe(true);

    stopNotice();
    stopReady();
  });

  test('putting off an update hides it for the rest of the launch and notifies optional defer()', () => {
    const defer = vi.fn(() => Promise.reject(new Error('offline')));
    const { sendReady, source } = fakeSource({ defer });
    const store = createUpdateNoticeStore(() => source);
    const stop = store.ready.subscribe(() => null);

    sendReady();
    expect(store.ready.current).toBe(true);

    store.putOffUpdate();
    expect(store.ready.current).toBe(false);
    expect(defer).toHaveBeenCalledOnce();

    sendReady();
    expect(store.ready.current).toBe(false);
    stop();
  });
});
