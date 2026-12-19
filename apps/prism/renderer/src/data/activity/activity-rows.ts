import { timeLeft } from '#data/activity/details-estimate';
import { outboxRows } from '#data/activity/outbox-rows';
import { pinnedRows } from '#data/activity/pinned-rows';
import { timeAgo } from '#data/time-ago';
import type { StatusDetail } from '@prism/design-system';
import {
  type Activity,
  type DetailsProgress,
  type FolderCheck,
  type ForgetProgress,
  IDLE_ACTIVITY,
  type JobCounts,
  type WalkProgress,
} from '@prism/shared';

/** What a row says when its kind of work is not under way. */
const IDLE = 'Idle';
/** What a row of work that waits because the user paused background work begins with. */
const PAUSED = 'Paused';
/**
 * What the Photo details row begins with while it waits for a launch's check of every folder. It is
 * one short word so the counts after it still fit in the panel.
 */
const AFTER_CHECK = 'Queued';

function counted(count: number, what: string) {
  return count > 0 ? [`${count.toLocaleString()} ${what}`] : [];
}

/**
 * The row for `label`, listing `counts`, or saying it is idle when there are none. Every row is
 * always there, in the same place, so the eye can follow one as its counts change.
 */
function statusRow(label: string, counts: string[]): StatusDetail {
  return counts.length > 0
    ? { active: true, label, value: counts.join(' · ') }
    : { active: false, label, value: IDLE };
}

/**
 * The row for jobs of one kind. While background work is `paused`, jobs that only wait say so
 * and show dimmed, as nothing of theirs runs; work the window shows still runs while paused.
 */
function jobsRow(label: string, { running, waiting }: JobCounts, paused: boolean) {
  if (paused && running === 0 && waiting > 0) {
    return { active: false, label, value: [PAUSED, ...counted(waiting, 'waiting')].join(' · ') };
  }
  return statusRow(label, [...counted(running, 'running'), ...counted(waiting, 'waiting')]);
}

/** How far a walk got through the folders it found, from 0 to 1. */
function walkFraction({ found, looked }: WalkProgress) {
  return found > 0 ? looked / found : 0;
}

/**
 * What the last check of every folder left behind: not checked yet this session, up to date, or
 * stopped part-way, with its bar as far as it got.
 */
function lastCheckStatus(check: FolderCheck | null, now: number): Omit<StatusDetail, 'label'> {
  if (!check) {
    return { active: false, progress: 0, value: 'Not checked yet' };
  }
  if (check.complete) {
    return {
      active: false,
      progress: 1,
      value: `Up to date · checked ${timeAgo(check.endedMs, now)}`,
    };
  }
  const percent = Math.floor(walkFraction(check) * 100);
  return {
    active: false,
    progress: walkFraction(check),
    value: check.fullRead
      ? `Full read paused · ${percent}% read`
      : `Check stopped · ${percent}% checked`,
  };
}

/**
 * The Folders row. In order, it shows the first of these that applies:
 * - the walk under way, and how far it has got, or that it is paused, as every walk is
 *   background work;
 * - that the share is offline;
 * - folders being read one at a time, outside a walk;
 * - what the last check of every folder left behind.
 *
 * It always has a progress bar, so the row keeps its height.
 */
function foldersRow(
  { lastCheck, offline, walk }: Activity,
  { isHost, jobs, now, paused }: { isHost: boolean; jobs: JobCounts; now: number; paused: boolean },
): StatusDetail {
  const label = 'Folders';
  const offlineLabel = isHost ? 'Host offline' : 'Share offline';
  if (walk) {
    const how = walk.fullRead ? 'Reading all' : 'Checking';
    const counts = `${walk.looked.toLocaleString()} of ${walk.found.toLocaleString()}`;
    // A walk waits while the share or host is offline, rather than failing, and while it is paused.
    let state = how;
    if (offline) {
      state = offlineLabel;
    } else if (paused) {
      state = PAUSED;
    }
    return {
      active: state === how,
      label,
      progress: walkFraction(walk),
      value: `${state} · ${counts}`,
    };
  }
  const last = lastCheckStatus(lastCheck, now);
  if (offline) {
    return { ...last, label, value: offlineLabel };
  }
  if (jobs.running + jobs.waiting > 0) {
    return { ...jobsRow(label, jobs, paused), progress: last.progress };
  }
  return { ...last, label };
}

/**
 * The Photo details row: how many of the library's photos have their details read, of how many.
 * Photos whose details could not be read count as read; once all are read, the row says how many
 * there are. While reading, its note under the bar says the time left, `left` ms. The note is on
 * its own line because the counts and the time left together don't fit beside the label. The
 * row always has a note, empty when there's nothing to say, so the rows below it never move.
 *
 * Until the catalog has counted the photos, it shows the reading jobs instead. Once counted, the
 * job counts are left out: they count only the photos picked to read next, not all that are left.
 * Like the Folders row, it always has a bar. While background work is `paused`, it says so,
 * unless a view needs details now, which are read even then. While background reads wait for a
 * launch's check of every folder (`afterCheck`) and no details are being read, it says that.
 */
function photoDetailsRow({
  afterCheck,
  details,
  jobs,
  left,
  paused,
}: {
  afterCheck: boolean;
  details: DetailsProgress | null;
  jobs: JobCounts;
  left: number | null;
  paused: boolean;
}) {
  if (!details) {
    return { ...jobsRow('Photo details', jobs, paused), note: '', progress: 0 };
  }
  const { photos, read, unreadable } = details;
  const progress = photos > 0 ? read / photos : 0;
  if (read >= photos) {
    return {
      active: false,
      label: 'Photo details',
      note: '',
      progress,
      value: ['All read', ...counted(unreadable, 'unreadable')].join(' · '),
    };
  }
  const reading = jobs.running > 0 || (!paused && !afterCheck && jobs.waiting > 0);
  const counts = `${read.toLocaleString()} of ${photos.toLocaleString()}`;
  return {
    active: reading,
    label: 'Photo details',
    note: reading && left !== null ? timeLeft(left) : '',
    progress,
    value: [...waitState({ afterCheck, paused, reading }), counts].join(' · '),
  };
}

/** Why the Photo details row waits, if it waits: the user's pause, or a launch's check. */
function waitState({
  afterCheck,
  paused,
  reading,
}: {
  afterCheck: boolean;
  paused: boolean;
  reading: boolean;
}) {
  if (reading) {
    return [];
  }
  if (paused) {
    return [PAUSED];
  }
  return afterCheck ? [AFTER_CHECK] : [];
}

/**
 * The Photo details row while every photo's details are being forgotten, which comes before
 * reading them all again: how far it has got, by entry number.
 */
function forgettingDetailsRow({ done, total }: ForgetProgress) {
  const progress = total > 0 ? Math.min(done / total, 1) : 0;
  return {
    active: true,
    label: 'Photo details',
    note: '',
    progress,
    value: `Forgetting · ${Math.round(progress * 100)}%`,
  };
}

/** What the rows are worked out with, besides the worker's activity. */
export interface RowContext {
  /** How long reading the remaining photos' details will take, if known. */
  detailsLeft: number | null;
  /** Whether the active library is served by a Prism Host rather than a local/SMB folder. */
  isHost?: boolean;
  /** The time, for saying how long ago the folders were checked. */
  now: number;
  /** Whether the user paused background work, as the main process says. */
  paused: boolean;
}

/** The activity panel's rows: one per kind of work, always in the same order. */
export function activityDetails(
  activity: Activity,
  { detailsLeft, isHost = false, now, paused }: RowContext,
): StatusDetail[] {
  const { details, forgettingDetails, jobs, unsavedEntries, rebuildingTree, rebuildingViews } =
    activity;
  const { decode, thumbnail } = jobs;
  // A thumbnail job keeps its place in the read queue while its photo is decoded, which is a
  // job of its own, so those decoding are taken out of the ones reading.
  const reading = Math.max(0, thumbnail.running - decode.running - decode.waiting);
  return [
    foldersRow(activity, { isHost, jobs: jobs.folder, now, paused }),
    forgettingDetails
      ? forgettingDetailsRow(forgettingDetails)
      : photoDetailsRow({
          afterCheck: activity.waitingForLaunchCheck,
          details,
          jobs: jobs.details,
          left: detailsLeft,
          paused,
        }),
    statusRow('Thumbnails', [
      ...counted(reading, 'reading'),
      ...counted(decode.running, 'decoding'),
      ...counted(thumbnail.waiting + decode.waiting, 'waiting'),
    ]),
    jobsRow('Folder covers', jobs.tile, paused),
    jobsRow('Conversions', jobs.conversion, paused),
    // A primary host reads each file it changed whole, to log it for mirrors.
    ...(isHost ? [jobsRow('Change log', jobs.hash, paused)] : []),
    statusRow(
      'Catalog writes',
      counted(unsavedEntries, unsavedEntries === 1 ? 'entry' : 'entries'),
    ),
    statusRow('View order', rebuildingViews ? ['Sorting'] : []),
    statusRow('Folder tree', rebuildingTree ? ['Rebuilding'] : []),
    ...outboxRows(activity.outbox),
    ...pinnedRows(activity.pinned, paused),
  ];
}

/** The rows before the worker has reported anything. */
export const IDLE_ROWS: StatusDetail[] = activityDetails(IDLE_ACTIVITY, {
  detailsLeft: null,
  now: 0,
  paused: false,
});
