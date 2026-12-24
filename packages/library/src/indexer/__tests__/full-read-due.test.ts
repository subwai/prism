import { fullReadDue } from '#indexer/full-read-due';
import { DAY_MS } from '@prism/shared';
import { expect, test } from 'vitest';

const NOW = 100 * DAY_MS;

test('a launch reads every folder in full once the last full read is over a week old, or none was', () => {
  expect(fullReadDue({ lastMs: null, startedMs: null }, NOW)).toEqual({ kind: 'new' });
  expect(fullReadDue({ lastMs: NOW - 8 * DAY_MS, startedMs: null }, NOW)).toEqual({ kind: 'new' });
  expect(fullReadDue({ lastMs: NOW - 7 * DAY_MS, startedMs: null }, NOW)).toEqual({ kind: 'none' });
  expect(fullReadDue({ lastMs: NOW - DAY_MS, startedMs: null }, NOW)).toEqual({ kind: 'none' });
});

test('a launch takes up again a full read the library closed during, unless it began over a week ago', () => {
  const started = NOW - 2 * DAY_MS;
  expect(fullReadDue({ lastMs: null, startedMs: started }, NOW)).toEqual({
    kind: 'resume',
    startedMs: started,
  });
  expect(fullReadDue({ lastMs: NOW - 9 * DAY_MS, startedMs: started }, NOW)).toEqual({
    kind: 'resume',
    startedMs: started,
  });
  expect(fullReadDue({ lastMs: null, startedMs: NOW - 7 * DAY_MS }, NOW)).toEqual({
    kind: 'resume',
    startedMs: NOW - 7 * DAY_MS,
  });
  expect(fullReadDue({ lastMs: null, startedMs: NOW - 8 * DAY_MS }, NOW)).toEqual({ kind: 'new' });
  // One began after the last got to the end, as the person asked, waits until a full read is due.
  expect(fullReadDue({ lastMs: NOW - DAY_MS, startedMs: NOW - DAY_MS / 2 }, NOW)).toEqual({
    kind: 'none',
  });
});
