import { formatBytes } from '#data/hosts/host-formatting';
import type { StatusDetail } from '@prism/design-system';
import type { PinnedCounts, PinnedOriginalsActivity, PinnedWait } from '@prism/shared';

const LABEL = 'Originals on this Mac';

/** Why downloads wait, in a few words for the activity panel. */
function describePinnedWait(wait: PinnedWait): string {
  switch (wait.kind) {
    case 'host-offline': {
      return 'Host offline';
    }
    case 'disk-nearly-full': {
      return `Stopped: under ${formatBytes(wait.minimumFreeBytes)} free`;
    }
    default: {
      return wait satisfies never;
    }
  }
}

/**
 * What the worker is doing with the pinned folders, in a word or two. Once it holds everything it
 * says so. Files the host couldn't send, as they changed there, wait for the catalog to catch up
 * with the host, and a pass stops while the user pauses background work.
 */
function pinnedState(
  { phase, wait }: PinnedOriginalsActivity,
  counts: PinnedCounts,
  paused: boolean,
): string {
  if (wait) {
    return describePinnedWait(wait);
  }
  switch (phase) {
    case 'counting': {
      return 'Counting';
    }
    case 'downloading': {
      return 'Downloading';
    }
    case 'idle': {
      if (counts.heldFiles >= counts.wantedFiles) {
        return 'All kept';
      }
      return paused ? 'Paused' : 'Waiting for the host';
    }
    default: {
      return phase satisfies never;
    }
  }
}

/**
 * The row of the originals this Mac keeps of a library on a host: how much of what the pinned
 * folders hold is here, by size, with the files counted in its note. Nothing pinned means no
 * copies. A library opened from a folder keeps none, so it has no row. The row always has a bar
 * and a note, so it keeps its height.
 */
export function pinnedRows(
  pinned: PinnedOriginalsActivity | null,
  paused: boolean,
): StatusDetail[] {
  if (!pinned) {
    return [];
  }
  const { counts, folders, phase } = pinned;
  if (folders.length === 0) {
    return [{ active: false, label: LABEL, note: '', progress: 0, value: 'No folders pinned' }];
  }
  if (!counts) {
    return [{ active: true, label: LABEL, note: '', progress: 0, value: 'Counting' }];
  }
  const { heldBytes, heldFiles, wantedBytes, wantedFiles } = counts;
  return [
    {
      active: phase !== 'idle' && pinned.wait === null,
      label: LABEL,
      note: `${heldFiles.toLocaleString()} of ${wantedFiles.toLocaleString()} files`,
      progress: wantedBytes > 0 ? heldBytes / wantedBytes : 1,
      value: [
        pinnedState(pinned, counts, paused),
        `${formatBytes(heldBytes)} of ${formatBytes(wantedBytes)}`,
      ].join(' · '),
    },
  ];
}
