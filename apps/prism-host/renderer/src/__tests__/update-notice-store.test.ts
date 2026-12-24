import { createFakeHostUpdates } from '#__tests__/fake-host-updates';
import { createHostUpdateNoticeStore, UPDATE_NOTICE_SHOWN_FOR_MS } from '#update-notice-store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('createHostUpdateNoticeStore', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('auto-hides check notices after UPDATE_NOTICE_SHOWN_FOR_MS and resets the timer on new notices', () => {
    const fake = createFakeHostUpdates();
    const store = createHostUpdateNoticeStore(fake.updates);
    const stop = store.notice.subscribe(() => {
      // keep subscription active
    });

    fake.sendUpdateNotice({ message: 'You’re up to date.', warning: false });
    expect(store.notice.current).toEqual({ message: 'You’re up to date.', warning: false });

    vi.advanceTimersByTime(UPDATE_NOTICE_SHOWN_FOR_MS - 1);
    expect(store.notice.current).not.toBeNull();

    fake.sendUpdateNotice({ message: 'Couldn’t check for updates: offline', warning: true });
    vi.advanceTimersByTime(UPDATE_NOTICE_SHOWN_FOR_MS - 1);
    expect(store.notice.current).toEqual({
      message: 'Couldn’t check for updates: offline',
      warning: true,
    });

    vi.advanceTimersByTime(1);
    expect(store.notice.current).toBeNull();
    stop();
  });

  it('keeps ready hidden once the user puts off the update for this launch', () => {
    const fake = createFakeHostUpdates();
    const store = createHostUpdateNoticeStore(fake.updates);
    const stop = store.ready.subscribe(() => {
      // keep subscription active
    });

    fake.sendUpdateReady();
    expect(store.ready.current).toBe(true);

    store.putOffUpdate();
    expect(store.ready.current).toBe(false);

    // Another ready notification in the same launch stays dismissed.
    fake.sendUpdateReady();
    expect(store.ready.current).toBe(false);
    stop();
  });
});
