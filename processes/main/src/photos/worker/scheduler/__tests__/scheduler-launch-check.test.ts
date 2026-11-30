import type { Priority } from '#photos/worker/scheduler/limits';
import { Scheduler } from '#photos/worker/scheduler/scheduler';
import type { JobKind } from '@prism/shared';
import { setImmediate } from 'node:timers/promises';
import { expect, onTestFinished, test, vi } from 'vitest';

function scheduler() {
  const controller = new AbortController();
  onTestFinished(() => controller.abort());
  return new Scheduler(controller.signal);
}

test('while a launch’s check runs, background details and thumbnails ahead wait, and start once it ends', async () => {
  const jobs = scheduler();
  jobs.setPaused('launch check', true);
  const work = vi.fn(() => Promise.resolve('done'));
  const held: [JobKind, Priority][] = [
    ['details', 'background'],
    ['thumbnail', 'ahead'],
  ];
  const waiting = held.map(([kind, priority]) => jobs.run(kind, priority, () => priority, work));
  await setImmediate();
  expect(work).not.toHaveBeenCalled();
  expect(jobs.jobCounts().details).toEqual({ running: 0, waiting: 1 });
  jobs.setPaused('launch check', false);
  await expect(Promise.all(waiting)).resolves.toEqual(['done', 'done']);
});

test('while a launch’s check runs, thumbnails on show, details a view needs and the check’s own looks run', async () => {
  const jobs = scheduler();
  jobs.setPaused('launch check', true);
  await expect(
    jobs.run(
      'thumbnail',
      'shown',
      () => 'visible',
      () => Promise.resolve('shown'),
    ),
  ).resolves.toBe('shown');
  await expect(
    jobs.run(
      'details',
      'a view sorts by',
      () => 'ahead',
      () => Promise.resolve('read'),
    ),
  ).resolves.toBe('read');
  await expect(
    jobs.run(
      'folder',
      'folder times',
      () => 'background',
      () => Promise.resolve('looked'),
    ),
  ).resolves.toBe('looked');
});

test('the scheduler says whether a launch’s check holds work back', () => {
  const jobs = scheduler();
  expect(jobs.isPaused('launch check')).toBe(false);
  jobs.setPaused('launch check', true);
  expect(jobs.isPaused('launch check')).toBe(true);
  jobs.setPaused('launch check', false);
  expect(jobs.isPaused('launch check')).toBe(false);
});
