import { RepeatingRun } from '#mechanisms/repeating-run';
import { setImmediate } from 'node:timers/promises';
import { expect, test, vi } from 'vitest';

/** Work whose runs each wait until `finish` is called, and which records their signals. */
function controlledWork() {
  const signals: AbortSignal[] = [];
  const finishers: (() => void)[] = [];
  const work = vi.fn(async (signal: AbortSignal) => {
    signals.push(signal);
    const { promise, resolve } = Promise.withResolvers<boolean>();
    finishers.push(() => resolve(true));
    signal.addEventListener('abort', () => resolve(false));
    await promise;
  });
  return { finish: () => finishers.at(-1)?.(), signals, work };
}

test('asking while a run is under way runs it once more after, however often it is asked', async () => {
  const { finish, work } = controlledWork();
  const run = new RepeatingRun(work, vi.fn());
  run.ask();
  run.ask();
  run.ask();
  expect(work).toHaveBeenCalledTimes(1);
  finish();
  await setImmediate();
  expect(work).toHaveBeenCalledTimes(2);
  finish();
  await run.underWay;
  expect(work).toHaveBeenCalledTimes(2);
});

test('an interrupted run aborts and starts again', async () => {
  const { finish, signals, work } = controlledWork();
  const run = new RepeatingRun(work, vi.fn());
  run.ask();
  run.interrupt();
  expect(signals[0]?.aborted).toBe(true);
  await setImmediate();
  expect(work).toHaveBeenCalledTimes(2);
  finish();
  await run.underWay;
});

test('a pause aborts the run, and it runs again only once the pause ends', async () => {
  const { finish, signals, work } = controlledWork();
  const run = new RepeatingRun(work, vi.fn());
  run.ask();
  run.setPaused(true);
  expect(signals[0]?.aborted).toBe(true);
  await run.underWay;
  run.ask();
  expect(work).toHaveBeenCalledTimes(1);
  run.setPaused(false);
  expect(work).toHaveBeenCalledTimes(2);
  finish();
  await run.underWay;
});

test('failures are reported, but not aborts, and a closed run runs no more', async () => {
  const onError = vi.fn();
  const work = vi.fn((signal: AbortSignal) => {
    if (signal.aborted) {
      return Promise.resolve();
    }
    return Promise.reject(new Error('the disk went away'));
  });
  const run = new RepeatingRun(work, onError);
  run.ask();
  await run.underWay;
  expect(onError).toHaveBeenCalledWith(new Error('the disk went away'));
  run.close();
  run.ask();
  expect(work).toHaveBeenCalledTimes(1);
});
