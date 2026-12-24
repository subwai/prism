import { SetAsideEditsDialog } from '#components/outbox/set-aside-edits-dialog';
import { activityDetails, IDLE_ROWS } from '#data/activity/activity-rows';
import { useActivity } from '#data/activity/activity-store';
import { pauseBackgroundWork, useBackgroundWorkPaused } from '#data/activity/background-work-store';
import { handOverRows } from '#data/activity/hand-over-rows';
import { useMinuteClock } from '#data/clocks';
import { useHandOverActivity } from '#data/hosts/hand-over-store';
import { isHostLibrary } from '#data/hosts/host-media-urls';
import { useLibrary } from '#hooks/use-library';
import { Button, StatusIndicator } from '@prism/design-system';
import { Pause, Play } from 'lucide-react';
import { type ReactNode, useState } from 'react';

/**
 * What the indicator's popover is titled; `checked` is whether the last look at every folder looked
 * at them all. A pause comes first, as the user must never wonder why work stopped.
 */
function titleOf({
  checked,
  isHost,
  offline,
  otherHost,
  paused,
  working,
}: {
  checked: boolean;
  isHost: boolean;
  offline: boolean;
  /** See `Activity.otherHost`. */
  otherHost: string | null;
  paused: boolean;
  working: boolean;
}) {
  const offlineSubject = isHost ? 'host' : 'share';
  const offlineHeading = isHost ? 'Host offline' : 'Share offline';
  if (paused) {
    return offline
      ? `Background work paused · ${offlineSubject} offline`
      : 'Background work paused';
  }
  if (offline) {
    return `${offlineHeading} · showing ${otherHost ? `photos from ${otherHost}` : 'the catalog'}`;
  }
  if (working) {
    return isHost ? 'Host working in the background' : 'Working in the background';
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
 * busy with, so the gallery does not render again each time that changes. While the share or host
 * is offline, the work waits for it rather than running, so it does not spin for it. While the user
 * has paused background work, it shows a pause sign instead. Its popover has a button to pause
 * or resume, and stays open while the pointer is over it.
 */
export function ActivityStatus({ busy, children }: { busy: boolean; children: ReactNode }) {
  const isHost = isHostLibrary(useLibrary().root);
  const reported = useActivity();
  const now = useMinuteClock();
  const paused = useBackgroundWorkPaused();
  const handOver = useHandOverActivity();
  const libraryRows = reported
    ? activityDetails(reported.activity, {
        detailsLeft: reported.detailsLeft,
        isHost,
        now,
        paused,
      })
    : IDLE_ROWS;
  const items = [...libraryRows, ...handOverRows(handOver)];
  const offline = reported?.activity.offline ?? false;
  const otherHost = reported?.activity.otherHost ?? null;
  const checked = reported?.activity.lastCheck?.complete ?? false;
  const working = items.some((item) => item.active);
  const hasSetAsideEdits = (reported?.activity.outbox?.setAsideEdits ?? 0) > 0;
  const [reviewing, setReviewing] = useState(false);
  return (
    <>
      <StatusIndicator
        busy={busy || (working && !offline)}
        paused={paused}
        details={{
          action: (
            <span className="flex gap-2">
              {hasSetAsideEdits && (
                <Button onClick={() => setReviewing(true)}>Review Set-Aside Edits</Button>
              )}
              <PauseButton paused={paused} />
            </span>
          ),
          items,
          title: titleOf({ checked, isHost, offline, otherHost, paused, working }),
        }}
      >
        {children}
      </StatusIndicator>
      {reviewing && <SetAsideEditsDialog onClose={() => setReviewing(false)} />}
    </>
  );
}
