import { activityDetails, IDLE_ROWS } from '#data/activity/activity-rows';
import { useActivity, useMinuteClock } from '#data/activity/activity-store';
import { pauseBackgroundWork, useBackgroundWorkPaused } from '#data/activity/background-work-store';
import { Button, StatusIndicator } from '@prism/design-system';
import { Pause, Play } from 'lucide-react';
import type { ReactNode } from 'react';

/**
 * What the indicator's popover is titled; `checked` is whether the last look at every folder looked
 * at them all. A pause comes first, as the user must never wonder why work stopped.
 */
function titleOf({
  checked,
  offline,
  paused,
  working,
}: {
  checked: boolean;
  offline: boolean;
  paused: boolean;
  working: boolean;
}) {
  if (paused) {
    return offline ? 'Background work paused · share offline' : 'Background work paused';
  }
  if (offline) {
    return 'Share offline · showing the catalog';
  }
  if (working) {
    return 'Working in the background';
  }
  return checked ? 'Nothing running · catalog up to date' : 'Nothing running';
}

/**
 * The popover's button that pauses background work in every open library, or resumes it. The
 * menu bar's File menu has the same, and both follow the main process, which holds the switch.
 */
function PauseButton({ paused }: { paused: boolean }) {
  return (
    <Button onClick={() => pauseBackgroundWork(!paused)}>
      {paused ? <Play /> : <Pause />}
      {paused ? 'Resume' : 'Pause'}
    </Button>
  );
}

/**
 * The status bar's indicator, busy while the view is, as `busy` says, or while the folder's
 * worker is busy with anything else, which hovering it lists. Only it reads what the worker is
 * busy with, so the gallery does not render again each time that changes. While the share is
 * offline, the work waits for it rather than running, so it does not spin for it. While the user
 * has paused background work, it shows a pause sign instead. Its popover has a button to pause
 * or resume, and stays open while the pointer is over it.
 */
export function ActivityStatus({ busy, children }: { busy: boolean; children: ReactNode }) {
  const reported = useActivity();
  const now = useMinuteClock();
  const paused = useBackgroundWorkPaused();
  const items = reported
    ? activityDetails(reported.activity, { detailsLeft: reported.detailsLeft, now, paused })
    : IDLE_ROWS;
  const offline = reported?.activity.offline ?? false;
  const checked = reported?.activity.lastCheck?.complete ?? false;
  const working = items.some((item) => item.active);
  return (
    <StatusIndicator
      busy={busy || (working && !offline)}
      paused={paused}
      details={{
        action: <PauseButton paused={paused} />,
        items,
        title: titleOf({ checked, offline, paused, working }),
      }}
    >
      {children}
    </StatusIndicator>
  );
}
