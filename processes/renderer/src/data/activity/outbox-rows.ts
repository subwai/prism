import { formatBytes } from '#data/hosts/host-formatting';
import type { StatusDetail } from '@prism/design-system';
import type { OutboxActivity, OutboxWait } from '@prism/shared';

/** Why the next edit waits, in a few words for the activity panel. */
function describeOutboxWait(wait: OutboxWait): string {
  switch (wait.kind) {
    case 'host-offline': {
      return 'Host offline';
    }
    case 'applying': {
      return 'Sending';
    }
    case 'uploading': {
      return 'Uploading';
    }
    case 'waiting-for-owner': {
      return `An owner must confirm ${wait.itemCount.toLocaleString()} items`;
    }
    case 'clock-too-far-ahead': {
      return 'This Mac’s clock was ahead; an owner can set it aside';
    }
    case 'library-offline': {
      return 'Library offline on the host';
    }
    case 'writing-paused': {
      return 'The host paused writing';
    }
    case 'refused': {
      return wait.detail;
    }
    default: {
      return wait satisfies never;
    }
  }
}

/** Whether the edits move along on their own, rather than waiting for someone or something. */
function isMoving(wait: OutboxWait | null) {
  return wait?.kind === 'applying' || wait?.kind === 'uploading';
}

/**
 * The rows of what waits to reach the primary host from a library on a host: the edits, with why
 * the next one waits and how many the host set aside, and the photos added here still to upload.
 * A library opened from a folder has no outbox, so no rows. Each row always has its note, empty
 * when there is nothing to say, so the rows keep their height.
 */
export function outboxRows(outbox: OutboxActivity | null): StatusDetail[] {
  if (!outbox) {
    return [];
  }
  const { setAsideEdits, wait, waitingAddBytes, waitingAdds, waitingEdits } = outbox;
  const setAsideNote =
    setAsideEdits > 0 ? `${setAsideEdits.toLocaleString()} set aside by the host` : '';
  const edits: StatusDetail =
    waitingEdits > 0
      ? {
          active: isMoving(wait),
          label: 'Edits to send',
          note: setAsideNote,
          value: [
            `${waitingEdits.toLocaleString()} waiting`,
            ...(wait ? [describeOutboxWait(wait)] : []),
          ].join(' · '),
        }
      : { active: false, label: 'Edits to send', note: setAsideNote, value: 'All sent' };
  const uploads: StatusDetail =
    waitingAdds > 0
      ? {
          active: isMoving(wait),
          label: 'Photos to upload',
          value: `${waitingAdds.toLocaleString()} · ${formatBytes(waitingAddBytes)}`,
        }
      : { active: false, label: 'Photos to upload', value: 'None' };
  return [edits, uploads];
}
