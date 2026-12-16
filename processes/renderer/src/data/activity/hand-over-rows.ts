import type { StatusDetail } from '@prism/design-system';
import type { HandOverActivity } from '@prism/shared';

/** The files counted in a row's note. */
function filesOf(sent: number, total: number): string {
  return `${sent.toLocaleString()} of ${total.toLocaleString()} photos and videos`;
}

/**
 * The row of the hand-over of this Mac's catalog to a host: how many photos and videos have
 * reached it. None until one starts. A stopped one says why; starting it again carries on.
 */
export function handOverRows(activity: HandOverActivity | null): StatusDetail[] {
  if (!activity) {
    return [];
  }
  const label = `Hand-over to ${activity.hostName}`;
  switch (activity.kind) {
    case 'counting': {
      return [{ active: true, label, note: '', progress: 0, value: 'Counting' }];
    }
    case 'sending': {
      const { sent, total } = activity;
      const progress = total > 0 ? sent / total : 1;
      return [{ active: true, label, note: filesOf(sent, total), progress, value: 'Sending' }];
    }
    case 'done': {
      const note = `${activity.sent.toLocaleString()} photos and videos`;
      return [{ active: false, label, note, progress: 1, value: 'Done' }];
    }
    case 'host-needs-update': {
      return [{ active: false, label, note: '', progress: 0, value: 'Update Prism Host first' }];
    }
    case 'failed': {
      const { sent, total } = activity;
      const progress = total > 0 ? sent / total : 0;
      const value = `Stopped: ${activity.error}`;
      return [{ active: false, label, note: filesOf(sent, total), progress, value }];
    }
    default: {
      return activity satisfies never;
    }
  }
}
