import { SpacedCall } from '#mechanisms/spaced-call';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

test('the first request calls at once, and those after it share one call an interval later', () => {
  const run = vi.fn();
  const call = new SpacedCall(run, 250);
  call.request();
  expect(run).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(100);
  call.request();
  call.request();
  vi.advanceTimersByTime(149);
  expect(run).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1);
  expect(run).toHaveBeenCalledTimes(2);
  // The call at the end of an interval starts another one.
  call.request();
  vi.advanceTimersByTime(249);
  expect(run).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(1);
  expect(run).toHaveBeenCalledTimes(3);
});

test('nothing is called unasked, and a request after a quiet interval calls at once', () => {
  const run = vi.fn();
  const call = new SpacedCall(run, 250);
  call.request();
  vi.advanceTimersByTime(1000);
  expect(run).toHaveBeenCalledTimes(1);
  call.request();
  expect(run).toHaveBeenCalledTimes(2);
});

test('a call made now takes the place of the one asked for, and spaces the next', () => {
  const run = vi.fn();
  const call = new SpacedCall(run, 250);
  call.request();
  call.request();
  vi.advanceTimersByTime(200);
  call.callNow();
  expect(run).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(1000);
  expect(run).toHaveBeenCalledTimes(2);
});

test('a cancelled call does not happen', () => {
  const run = vi.fn();
  const call = new SpacedCall(run, 250);
  call.request();
  call.request();
  call.cancel();
  vi.advanceTimersByTime(1000);
  expect(run).toHaveBeenCalledTimes(1);
});
