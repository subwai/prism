import type { ViewSpec } from '#views';

// Showing photos on a Samsung Frame, a TV that hangs as a picture frame. Main sends the TV one
// photo at a time from what a view shows, in a random order, for as long as Prism runs with the
// library open. The window chooses the TV and the photos, and shows how it is going.

/** IPC channels of the TV slideshow, which main answers. */
export const FRAME_TV_CHANNELS = {
  find: 'frame-tv:find',
  start: 'frame-tv:start',
  status: 'frame-tv:status',
  statusChanged: 'frame-tv:status-changed',
  stop: 'frame-tv:stop',
} as const;

/** How long the TV may show each photo, in minutes. */
export const FRAME_TV_INTERVALS = [5, 15, 30, 60, 180, 1440] as const;
export type FrameTVInterval = (typeof FRAME_TV_INTERVALS)[number];

/** A TV to show photos on. */
export interface FrameTVPlace {
  /** Its IP address. */
  address: string;
  /** The name its owner gave it, or its address if it was typed in. */
  name: string;
}

/** What to show, where, and how long each photo stays. */
export interface FrameTVStartInput {
  tv: FrameTVPlace;
  /** The view whose photos to show. */
  spec: ViewSpec;
  /** What the window calls that view's folder, to show later. */
  folderName: string;
  intervalMinutes: FrameTVInterval;
}

/** How starting went: the TV's owner may not allow Prism, or the TV may not be there. */
export type FrameTVStartResult = { kind: 'started' } | { kind: 'failed'; error: string };

/** How the TV slideshow is going. */
export type FrameTVStatus =
  /** Nothing is being shown. `lastTV` is the TV used last, to offer again. */
  | { kind: 'off'; lastTV: FrameTVPlace | null }
  | {
      kind: 'on';
      tv: FrameTVPlace;
      folderName: string;
      intervalMinutes: FrameTVInterval;
      /** The name of the photo on the TV, once one has been shown since Prism opened. */
      shownPhoto: string | null;
      /** Why the last try showed no new photo, such as the TV being watched, or `null`. */
      problem: string | null;
    };

/** What the window can ask main about showing photos on a TV. */
export interface FrameTVAPI {
  /** Looks for Frames on the network, which takes a few seconds. */
  find: () => Promise<FrameTVPlace[]>;
  /**
   * Starts showing photos in place of any shown now. The first time, the TV asks its owner to
   * allow Prism, and this waits up to a minute for the answer.
   */
  start: (input: FrameTVStartInput) => Promise<FrameTVStartResult>;
  /** Stops changing the photo; the last one stays on the TV. */
  stop: () => Promise<void>;
  status: () => Promise<FrameTVStatus>;
  /** Subscribes to changes of the status; returns the unsubscribe function. */
  onStatusChange: (listener: (status: FrameTVStatus) => void) => () => void;
}
