import { CONVERSION_CONCURRENCY, THUMBNAIL_CONCURRENCY, THUMBNAIL_READS } from '@prism/media';
import type { JobKind } from '@prism/shared';

/**
 * How much a piece of disk work matters now, highest first: what the window shows, what is just
 * ahead of its scroll, and what keeps the catalog true to the disk in the background.
 */
export const PRIORITIES = ['visible', 'ahead', 'background'] as const;
export type Priority = (typeof PRIORITIES)[number];

/**
 * How many jobs of each kind may run at once, by priority. A job starts only while two things
 * hold: fewer than its priority's limit run at its priority or lower, and fewer than the
 * `visible` limit run in all. Lower priorities get fewer slots, so work the window shows never
 * waits for a slot to free.
 */
export const LIMITS: Record<JobKind, Record<Priority, number>> = {
  conversion: {
    ahead: CONVERSION_CONCURRENCY,
    background: 0,
    visible: CONVERSION_CONCURRENCY,
  },
  // Thumbnails ahead of the scroll leave one decode for the next tile scrolled into view.
  decode: {
    ahead: Math.max(1, THUMBNAIL_CONCURRENCY - 1),
    background: 0,
    visible: THUMBNAIL_CONCURRENCY,
  },
  // Photos' details are read eight at a time in the background, whether or not Prism is the
  // focused app, and 16 at a time while a view needs them. On a share of 7200 rpm disks, reading
  // more at once stops helping at about four: 53–61 photos a second at four, 64 at eight, 61–68
  // at 12 and 58 at 16. Eight is as fast as 12 and leaves the disks to other work sooner.
  details: { ahead: 16, background: 8, visible: 16 },
  // A network share answers many folder reads at once about as fast as one. The background re-check
  // of every folder leaves a few slots for the folders the window asks for.
  folder: { ahead: 16, background: 12, visible: 16 },
  // A primary host reads the files its mirrors copy one part at a time: on spinning disks, one long
  // read beside the details reads keeps both near the disk's pace.
  mirror: { ahead: 1, background: 1, visible: 1 },
  // Thumbnails ahead of the scroll leave half the reads to the tiles scrolled into view. Only
  // Prism Host makes any in the background, when it is set to make them all. Each reads a whole
  // photo, and on 7200 rpm disks more than four reads at once are hardly faster.
  thumbnail: { ahead: Math.floor(THUMBNAIL_READS / 2), background: 4, visible: THUMBNAIL_READS },
  // Reading a tile can open up to 256 folders, so only a few run at once.
  tile: { ahead: 4, background: 4, visible: 4 },
};

/**
 * `limits` with no room for background work, for while the user has paused it. Work the window
 * shows and work ahead of its scroll keep their slots.
 */
export function withoutBackground(limits: typeof LIMITS): typeof LIMITS {
  return Object.fromEntries(
    Object.entries(limits).map(([kind, byPriority]) => [kind, { ...byPriority, background: 0 }]),
  ) as typeof LIMITS;
}

/**
 * `limits` for while a launch's check of every folder runs: photos' details read in the
 * background and thumbnails ahead of the scroll wait. Thumbnails on show and details a view needs
 * now keep their slots, as under the user's pause.
 *
 * The check looks up the times of every folder, 43,000 on a large share. Measured on such a share
 * with 12 details read at a time beside it, it took 41–47 s; with them waiting, 36–41 s. The
 * lookups alone took 21–36 s that day, at a load average of 5.6–7.7.
 */
export function withLaunchCheckFirst(limits: typeof LIMITS): typeof LIMITS {
  return {
    ...limits,
    details: { ...limits.details, background: 0 },
    mirror: { ...limits.mirror, background: 0 },
    thumbnail: { ...limits.thumbnail, ahead: 0, background: 0 },
  };
}

/**
 * Background jobs of a kind wait while foreground work of these kinds is waiting or running.
 * Photos' details are not read in the background while thumbnails or originals the window wants
 * are being made, and files aren't read for mirrors while those or details a view needs are. Nor
 * are thumbnails made in the background while someone waits for one.
 */
const BACKGROUND_WAITS_FOR: Partial<Record<JobKind, JobKind[]>> = {
  details: ['thumbnail', 'conversion'],
  mirror: ['thumbnail', 'conversion', 'details'],
  thumbnail: ['thumbnail', 'conversion'],
};

/**
 * How many jobs of a kind may wait. The window asks for thumbnails and tiles as they come into
 * view, and for conversions as the viewer opens photos. The callers of the other kinds limit
 * themselves.
 */
export const MAX_WAITING: Partial<Record<JobKind, number>> = {
  conversion: 64,
  thumbnail: 256,
  tile: 256,
};

/** A job's kind and how much it matters now; `null` priority if nothing wants it any more. */
export interface PrioritizedJob {
  kind: JobKind;
  priority: Priority | null;
}

function rank(priority: Priority | null) {
  return priority === null ? PRIORITIES.length : PRIORITIES.indexOf(priority);
}

/** The kinds that have work above background priority waiting or running. */
function foregroundKinds(jobs: readonly PrioritizedJob[]) {
  const foreground = jobs.filter(({ priority }) => priority !== null && priority !== 'background');
  return new Set(foreground.map(({ kind }) => kind));
}

/** Whether a job must wait because it is background work and `busy` kinds have foreground work. */
function waitsForForeground(kind: JobKind, priority: Priority, busy: Set<JobKind>) {
  return (
    priority === 'background' && (BACKGROUND_WAITS_FOR[kind] ?? []).some((other) => busy.has(other))
  );
}

/** Whether a job of `kind` and `priority` fits beside the `running` jobs. */
function hasRoom(
  kind: JobKind,
  priority: Priority,
  running: readonly PrioritizedJob[],
  limits: typeof LIMITS,
) {
  const sameKind = running.filter((job) => job.kind === kind);
  const atOrBelow = sameKind.filter((job) => rank(job.priority ?? 'background') >= rank(priority));
  return sameKind.length < limits[kind].visible && atOrBelow.length < limits[kind][priority];
}

/** The indices of `waiting`, highest priority first, and oldest first within a priority. */
function indicesByPriority(waiting: readonly PrioritizedJob[]) {
  return waiting
    .map((_job, index) => index)
    .toSorted(
      (left, right) =>
        rank(waiting[left]?.priority ?? null) - rank(waiting[right]?.priority ?? null),
    );
}

/**
 * Returns the indices of the `waiting` jobs to start now beside the `running` ones. The most
 * wanted start first, and the oldest first within a priority, as far as `limits` allow.
 * - A waiting job nothing wants is never started.
 * - A running job nothing wants counts as background work.
 * - Running jobs over a limit, as after the limits were lowered, keep running, and no job of
 *   theirs starts until fewer run.
 */
export function jobsToStart(
  waiting: readonly PrioritizedJob[],
  running: readonly PrioritizedJob[],
  limits: typeof LIMITS = LIMITS,
): number[] {
  const busy = foregroundKinds([...waiting, ...running]);
  const now = [...running];
  const started: number[] = [];
  for (const index of indicesByPriority(waiting)) {
    const { kind, priority } = waiting[index] as PrioritizedJob;
    if (
      priority !== null &&
      !waitsForForeground(kind, priority, busy) &&
      hasRoom(kind, priority, now, limits)
    ) {
      now.push({ kind, priority });
      started.push(index);
    }
  }
  return started;
}
