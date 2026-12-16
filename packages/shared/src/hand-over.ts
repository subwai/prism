// A one-time hand-over of a library's catalog between its two connections, so the receiving side
// adopts the details and thumbnails the other already read rather than reading every photo
// again: this Mac's catalog of a share to the library's Prism Host, or this Mac's copy of the
// host's catalog to the share's. Main runs it; the window starts it and shows how far it has got.

/** IPC channels of the hand-over, which main answers. */
export const HAND_OVER_CHANNELS = {
  activity: 'hand-over:activity',
  activityChanged: 'hand-over:activity-changed',
  startFromHost: 'hand-over:start-from-host',
  startToHost: 'hand-over:start-to-host',
} as const;

/** Which way a hand-over goes: this Mac's catalog of the share to a host, or back. */
export type HandOverDirection = 'to-host' | 'from-host';

/** Which host a hand-over is with, and which way it goes. */
interface HandOverSubject {
  hostName: string;
  direction: HandOverDirection;
}

/** How far a hand-over has got. */
export type HandOverProgress =
  /** Counting what there is to hand over. */
  | { kind: 'counting' }
  /** `sent` of `total` photos and videos have been handed over. */
  | { kind: 'sending'; sent: number; total: number }
  /** Every page was kept; the receiver adopts them as it reads its folders. */
  | { kind: 'done'; sent: number }
  /** The host reads none of the details formats this build writes, so nothing was sent. */
  | { kind: 'host-needs-update' }
  /** It stopped, after `sent` of `total`; starting it again carries on from there. */
  | { kind: 'failed'; sent: number; total: number; error: string };

/** How a hand-over is going, for the activity panel. */
export type HandOverActivity = HandOverSubject & HandOverProgress;

/** How asking for a hand-over went. */
export type HandOverStart =
  /** The person closed the folder dialog without picking one. */
  | { kind: 'cancelled' }
  /** It started; the activity panel shows how it goes. */
  | { kind: 'started' }
  /** This Mac's catalog holds no library at the folder picked, so there is nothing to send. */
  | { kind: 'no-catalog'; folder: string }
  /** This Mac has no copy of the host's catalog yet: the library was never opened from it here. */
  | { kind: 'no-host-catalog' };

/** What the window can ask main about the hand-over. */
export interface HandOverAPI {
  /**
   * Asks which folder on the share holds the library of `hostId`, and hands this Mac's catalog of
   * it to the host in the background (owner only). Starting it again after it stopped carries on.
   */
  startToHost: (hostId: string) => Promise<HandOverStart>;
  /**
   * Asks which folder on the share holds the library of `hostId`, and hands this Mac's copy of
   * the host's catalog to this Mac's catalog of the share, in the background. Starting it again
   * after it stopped carries on.
   */
  startFromHost: (hostId: string) => Promise<HandOverStart>;
  /** How the last hand-over since the app opened went, or `null` if there was none. */
  activity: () => Promise<HandOverActivity | null>;
  /** Subscribes to changes of the hand-over's activity; returns the unsubscribe function. */
  onActivity: (listener: (activity: HandOverActivity) => void) => () => void;
}
