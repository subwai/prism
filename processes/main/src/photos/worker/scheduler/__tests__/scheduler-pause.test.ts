import type { Priority } from '#photos/worker/scheduler/limits';
import { Scheduler } from '#photos/worker/scheduler/scheduler';
import { setImmediate } from 'node:timers/promises';
import { expect, onTestFinished, test, vi } from 'vitest';

function scheduler() {
  const controller = new AbortController();
  onTestFinished(() => controller.abort());
  return new Scheduler(controller.signal);
}

test('while the user pauses background work, background jobs wait and start at once on resume', async () => {
  const jobs = scheduler();
  const work = vi.fn(() => Promise.resolve('read'));
  jobs.setPaused('user', true);
  const read = jobs.run('details', 'a', () => 'background', work);
  await setImmediate();
  expect(work).not.toHaveBeenCalled();
  expect(jobs.jobCounts().details).toEqual({ running: 0, waiting: 1 });
  jobs.setPaused('user', false);
  await expect(read).resolves.toBe('read');
});

test('while background work is paused, work on show and ahead of the scroll still runs', async () => {
  const jobs = scheduler();
  jobs.setPaused('user', true);
  await expect(
    jobs.run(
      'thumbnail',
      'a',
      () => 'visible',
      () => Promise.resolve('shown'),
    ),
  ).resolves.toBe('shown');
  await expect(
    jobs.run(
      'thumbnail',
      'b',
      () => 'ahead',
      () => Promise.resolve('ahead'),
    ),
  ).resolves.toBe('ahead');
});

test('a background job the window comes to need runs while background work is paused', async () => {
  const jobs = scheduler();
  jobs.setPaused('user', true);
  let priority: Priority = 'background';
  const work = vi.fn(() => Promise.resolve('read'));
  const read = jobs.run('details', 'a', () => priority, work);
  await setImmediate();
  expect(work).not.toHaveBeenCalled();
  priority = 'ahead';
  jobs.reschedule();
  await expect(read).resolves.toBe('read');
});

test('background jobs already running finish when the user pauses', async () => {
  const jobs = scheduler();
  const running = Promise.withResolvers<string>();
  const read = jobs.run(
    'folder',
    'a',
    () => 'background',
    () => running.promise,
  );
  await setImmediate();
  expect(jobs.jobCounts().folder).toEqual({ running: 1, waiting: 0 });
  jobs.setPaused('user', true);
  running.resolve('read');
  await expect(read).resolves.toBe('read');
});

test('the user’s pause and the share being offline are two reasons, and work waits until both go', async () => {
  const jobs = scheduler();
  const work = vi.fn(() => Promise.resolve('read'));
  jobs.setPaused('user', true);
  jobs.setPaused('offline', true);
  const shown = jobs.run('folder', 'shown', () => 'visible', work);
  const background = jobs.run('folder', 'background', () => 'background', work);
  await setImmediate();
  expect(work).not.toHaveBeenCalled();
  // The share is back, so what the window shows runs, while background work stays paused.
  jobs.setPaused('offline', false);
  await expect(shown).resolves.toBe('read');
  expect(jobs.jobCounts().folder).toEqual({ running: 0, waiting: 1 });
  expect(jobs.isPaused('user')).toBe(true);
  jobs.setPaused('user', false);
  await expect(background).resolves.toBe('read');
});
