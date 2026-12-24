import { createUpdateNoticeStore, UPDATE_NOTICE_SHOWN_FOR_MS } from '#data/notices/update-notice';
import type { AppAPI, UpdateNotice } from '@prism/shared';
import { afterEach, expect, test, vi } from 'vitest';

afterEach(() => {
  vi.useRealTimers();
});

function fakeUpdatesAPI() {
  const noticeListeners = new Set<(notice: UpdateNotice) => void>();
  const readyListeners = new Set<() => void>();
  const api: AppAPI['updates'] = {
    install: vi.fn(),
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
    api,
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
  };
}

test('a check notice shows for 5 seconds and then clears', () => {
  vi.useFakeTimers();
  const { api, sendNotice } = fakeUpdatesAPI();
  const store = createUpdateNoticeStore(() => api);
  const unsubscribe = store.subscribeNotice(() => null);

  const notice: UpdateNotice = {
    message: 'You’re up to date: Prism 1.4.0 is the newest version.',
    warning: false,
  };
  sendNotice(notice);
  expect(store.getNotice()).toEqual(notice);

  vi.advanceTimersByTime(UPDATE_NOTICE_SHOWN_FOR_MS - 1);
  expect(store.getNotice()).toEqual(notice);

  vi.advanceTimersByTime(1);
  expect(store.getNotice()).toBeNull();
  unsubscribe();
});

test('a downloaded update stays ready across time and gives way only while a check notice is shown', () => {
  vi.useFakeTimers();
  const { api, sendNotice, sendReady } = fakeUpdatesAPI();
  const store = createUpdateNoticeStore(() => api);
  const stopNotice = store.subscribeNotice(() => null);
  const stopReady = store.subscribeReady(() => null);

  sendReady();
  expect(store.getReady()).toBe(true);
  vi.advanceTimersByTime(60_000);
  expect(store.getReady()).toBe(true);

  sendNotice({ message: 'Couldn’t check for updates: offline', warning: true });
  expect(store.getNotice()).toEqual({
    message: 'Couldn’t check for updates: offline',
    warning: true,
  });
  expect(store.getReady()).toBe(true);

  vi.advanceTimersByTime(UPDATE_NOTICE_SHOWN_FOR_MS);
  expect(store.getNotice()).toBeNull();
  expect(store.getReady()).toBe(true);

  stopNotice();
  stopReady();
});

test('putting off an update hides it for the rest of the launch even if notified again', () => {
  const { api, sendReady } = fakeUpdatesAPI();
  const store = createUpdateNoticeStore(() => api);
  const stop = store.subscribeReady(() => null);

  sendReady();
  expect(store.getReady()).toBe(true);
  store.putOffUpdate();
  expect(store.getReady()).toBe(false);
  sendReady();
  expect(store.getReady()).toBe(false);
  stop();
});
