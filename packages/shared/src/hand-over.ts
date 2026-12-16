// A one-time hand-over of this Mac's catalog of a library on a share to the library's Prism Host,
// so the host adopts the details and thumbnails this Mac already read rather than reading every
// photo again. Main runs it; the window starts it and shows how far it has got.

/** IPC channels of the hand-over, which main answers. */
export const HAND_OVER_CHANNELS = {
  activity: 'hand-over:activity',
  activityChanged: 'hand-over:activity-changed',
  start: 'hand-over:start',
} as const;

/** How the hand-over to a host is going, for the activity panel. */
export type HandOverActivity =
  /** Counting what there is to send. */
  | { kind: 'counting'; hostName: string }
  /** Sending pages: `sent` of `total` photos and videos have reached the host. */
  | { kind: 'sending'; hostName: string; sent: number; total: number }
  /** Every page reached the host, which adopts them as it reads its folders. */
  | { kind: 'done'; hostName: string; sent: number }
  /** The host reads none of the details formats this build writes, so nothing was sent. */
  | { kind: 'host-needs-update'; hostName: string }
  /** It stopped, after `sent` of `total`; starting it again carries on from there. */
  | { kind: 'failed'; hostName: string; sent: number; total: number; error: string };

/** How asking for a hand-over went. */
export type HandOverStart =
  /** The person closed the folder dialog without picking one. */
  | { kind: 'cancelled' }
  /** It started; the activity panel shows how it goes. */
  | { kind: 'started' }
  /** This Mac's catalog holds no library at the folder picked, so there is nothing to send. */
  | { kind: 'no-catalog'; folder: string };

/** What the window can ask main about the hand-over. */
export interface HandOverAPI {
  /**
   * Asks which folder on the share holds the library of `hostId`, and hands this Mac's catalog of
   * it to the host in the background (owner only). Starting it again after it stopped carries on.
   */
  start: (hostId: string) => Promise<HandOverStart>;
  /** How the last hand-over since the app opened went, or `null` if there was none. */
  activity: () => Promise<HandOverActivity | null>;
  /** Subscribes to changes of the hand-over's activity; returns the unsubscribe function. */
  onActivity: (listener: (activity: HandOverActivity) => void) => () => void;
}
