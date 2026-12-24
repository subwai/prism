import { activityDetails } from '#data/activity/activity-rows';
import { type Activity, IDLE_ACTIVITY, type JobCounts, type JobKind } from '@prism/shared';
import { expect, test } from 'vitest';

/** The time the rows are put into words at. */
const NOW = 1_800_000_000_000;

function activity({
  jobs = {},
  ...rest
}: Partial<Omit<Activity, 'jobs'>> & {
  jobs?: Partial<Record<JobKind, JobCounts>>;
} = {}): Activity {
  return { ...IDLE_ACTIVITY, ...rest, jobs: { ...IDLE_ACTIVITY.jobs, ...jobs } };
}

/** The photo details row of `of`, with `left` ms of reading left. */
function photoDetails(of: Activity, left: number | null, paused = false) {
  return activityDetails(of, { detailsLeft: left, now: NOW, paused })[1];
}

test('thumbnails count the photos read, decoded, and waiting for either', () => {
  // A thumbnail's job runs from its read through its decode.
  const jobs = { decode: { running: 8, waiting: 2 }, thumbnail: { running: 26, waiting: 38 } };
  expect(
    activityDetails(activity({ jobs }), { detailsLeft: null, now: NOW, paused: false })[2]?.value,
  ).toBe('16 reading · 8 decoding · 40 waiting');
});

test('the photo details row shows how far forgetting every photo’s details has got', () => {
  const forgetting = activity({
    details: { photos: 10, read: 10, unreadable: 0 },
    forgettingDetails: { done: 20_000, total: 80_000 },
  });
  expect(photoDetails(forgetting, null)).toMatchObject({
    progress: 0.25,
    value: 'Forgetting · 25%',
  });
});

test('while background work is paused, details a view needs now still show as read', () => {
  const details = { photos: 1_746_119, read: 28_096, unreadable: 0 };
  const jobs = { details: { running: 16, waiting: 40 } };
  expect(photoDetails(activity({ details, jobs }), 3_600_000, true)).toMatchObject({
    active: true,
    note: 'about 1 h left',
    value: '28,096 of 1,746,119',
  });
});
