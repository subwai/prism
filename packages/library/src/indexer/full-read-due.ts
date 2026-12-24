import type { FullReads } from '@prism/catalog';
import { DAY_MS } from '@prism/shared';

/**
 * How long each launch's check of a library reads only the folders that changed before it reads
 * every folder in full again, for what their times miss: folders whose times a tool set back,
 * and files rewritten in place. A full read that began longer ago than this is too old to take
 * up again.
 */
const FULL_READ_EVERY_MS = 7 * DAY_MS;

/**
 * Which full read a launch's check makes:
 * - `none`, because the last one got to the end within the last week;
 * - `resume` the one the library closed during, from when it started, unless that was over a
 *   week ago;
 * - otherwise a `new` one.
 */
export type FullReadDue =
  | { kind: 'none' }
  | { kind: 'resume'; startedMs: number }
  | { kind: 'new' };

/** Which full read a launch's check at `now` makes, from the library's `FullReads`. */
export function fullReadDue({ lastMs, startedMs }: FullReads, now: number): FullReadDue {
  if (lastMs !== null && now - lastMs <= FULL_READ_EVERY_MS) {
    return { kind: 'none' };
  }
  return startedMs !== null && now - startedMs <= FULL_READ_EVERY_MS
    ? { kind: 'resume', startedMs }
    : { kind: 'new' };
}
