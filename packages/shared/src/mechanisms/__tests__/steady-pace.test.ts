import { SteadyPace } from '#mechanisms/steady-pace';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

/** Records the time each of `count` turns starts, all asked for at once. */
async function turnTimes(pace: SteadyPace, count: number): Promise<number[]> {
  const start = Date.now();
  const times: number[] = [];
  const turns = Array.from({ length: count }, () =>
    pace.waitForTurn().then(() => times.push(Date.now() - start)),
  );
  await vi.runAllTimersAsync();
  await Promise.all(turns);
  return times;
}

test('the first turn starts at once', async () => {
  await expect(turnTimes(new SteadyPace(20), 1)).resolves.toEqual([0]);
});

test('turns asked for at once start a steady gap apart, in order', async () => {
  await expect(turnTimes(new SteadyPace(20), 4)).resolves.toEqual([0, 50, 100, 150]);
});

test('a turn after a quiet spell starts at once', async () => {
  const pace = new SteadyPace(10);
  await turnTimes(pace, 2);
  vi.advanceTimersByTime(1000);
  await expect(turnTimes(pace, 1)).resolves.toEqual([0]);
});

test('a pace of no turns is refused', () => {
  expect(() => new SteadyPace(0)).toThrow(RangeError);
});
