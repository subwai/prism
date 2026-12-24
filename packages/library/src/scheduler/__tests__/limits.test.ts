import { jobsToStart, LIMITS, type PrioritizedJob, type Priority } from '#scheduler/limits';
import { expect, test } from 'vitest';

function jobs(
  kind: PrioritizedJob['kind'],
  priority: Priority | null,
  count: number,
): PrioritizedJob[] {
  return Array.from({ length: count }, () => ({ kind, priority }));
}

test('the most wanted work starts first, and of the same priority the oldest', () => {
  const waiting: PrioritizedJob[] = [
    { kind: 'folder', priority: 'background' },
    { kind: 'folder', priority: 'visible' },
    { kind: 'folder', priority: 'ahead' },
    { kind: 'folder', priority: 'visible' },
  ];
  const running = jobs('folder', 'visible', LIMITS.folder.visible - 2);
  expect(jobsToStart(waiting, running)).toEqual([1, 3]);
});

test('lower priorities leave slots free for work on show', () => {
  // However many wait ahead of the scroll, reads and a decode stay free.
  for (const kind of ['thumbnail', 'decode'] as const) {
    expect(jobsToStart(jobs(kind, 'ahead', LIMITS[kind].visible + 4), [])).toHaveLength(
      LIMITS[kind].ahead,
    );
    expect(LIMITS[kind].ahead).toBeLessThan(LIMITS[kind].visible);
    const aheadRunning = jobs(kind, 'ahead', LIMITS[kind].ahead);
    expect(jobsToStart(jobs(kind, 'visible', 1), aheadRunning)).toEqual([0]);
  }
  // More photos are read at once than decoded.
  expect(LIMITS.thumbnail.visible).toBeGreaterThan(LIMITS.decode.visible);
  // The re-check of every folder leaves folders for the window to ask for.
  const background = jobs('folder', 'background', LIMITS.folder.background);
  expect(jobsToStart(jobs('folder', 'background', 1), background)).toEqual([]);
  expect(jobsToStart(jobs('folder', 'visible', 1), background)).toEqual([0]);
});

test('no kind runs more than its limit, whatever the priorities', () => {
  const full = jobs('tile', 'visible', LIMITS.tile.visible);
  expect(jobsToStart(jobs('tile', 'visible', 3), full)).toEqual([]);
  expect(jobsToStart(jobs('folder', 'visible', 1), full)).toEqual([0]);
});

test('photos’ details make way for thumbnails on show, unless a view needs them', () => {
  const details = jobs('details', 'background', 1);
  expect(jobsToStart(details, [])).toEqual([0]);
  expect(jobsToStart(details, jobs('thumbnail', 'visible', 1))).toEqual([]);
  expect(jobsToStart([...jobs('conversion', 'visible', 1), ...details], [])).toEqual([0]);
  // A sort by date taken wants them now.
  expect(jobsToStart(jobs('details', 'ahead', 1), jobs('thumbnail', 'visible', 1))).toEqual([0]);
  // Folders are read beside thumbnails.
  expect(jobsToStart(jobs('folder', 'background', 1), jobs('thumbnail', 'visible', 1))).toEqual([
    0,
  ]);
});

test('a primary host reads for one mirror at a time, after thumbnails and details wanted now', () => {
  const forMirrors = jobs('mirror', 'background', 2);
  expect(jobsToStart(forMirrors, [])).toEqual([0]);
  expect(jobsToStart(forMirrors, jobs('thumbnail', 'visible', 1))).toEqual([]);
  expect(jobsToStart(forMirrors, jobs('details', 'ahead', 1))).toEqual([]);
  // Details read in the background don't hold it up.
  expect(jobsToStart(forMirrors, jobs('details', 'background', 8))).toEqual([0]);
});

test('eight photos’ details are read at once in the background, and 16 while a view needs them', () => {
  const waiting = jobs('details', 'background', 16);
  expect(jobsToStart(waiting, [])).toHaveLength(8);
  // They make way for thumbnails on show, and leave room for a view that needs them.
  expect(jobsToStart(waiting, jobs('thumbnail', 'visible', 1))).toEqual([]);
  const background = jobs('details', 'background', 8);
  expect(jobsToStart(jobs('details', 'ahead', 16), background)).toHaveLength(8);
});

test('running work over a lowered limit goes on, and none starts until fewer run', () => {
  const running = jobs('details', 'background', 12);
  expect(jobsToStart(jobs('details', 'background', 1), running)).toEqual([]);
  expect(jobsToStart(jobs('details', 'background', 1), running.slice(0, 3))).toEqual([0]);
});

test('work nothing wants is never started, and is not running work to make way for', () => {
  expect(jobsToStart(jobs('thumbnail', null, 2), [])).toEqual([]);
  expect(jobsToStart(jobs('details', 'background', 1), jobs('thumbnail', null, 1))).toEqual([0]);
});

test('thumbnails are made in the background only while nobody waits for one', () => {
  const background = jobs('thumbnail', 'background', 8);
  expect(jobsToStart(background, [])).toHaveLength(LIMITS.thumbnail.background);
  expect(jobsToStart(background, jobs('thumbnail', 'visible', 1))).toEqual([]);
  // One wanted now starts beside those already being made.
  expect(jobsToStart(jobs('thumbnail', 'visible', 1), background.slice(0, 4))).toEqual([0]);
});
