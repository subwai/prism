import type { HandOverActivity, HandOverDirection, HandOverProgress } from '@prism/shared';

/**
 * Reports a hand-over's progress with `hostName` and `direction` to `report`, returning the
 * activity it reported.
 */
export function reporterOf(
  subject: { hostName: string; direction: HandOverDirection },
  report: (activity: HandOverActivity) => void,
): (progress: HandOverProgress) => HandOverActivity {
  return (progress) => {
    const activity = { ...progress, ...subject };
    report(activity);
    return activity;
  };
}
