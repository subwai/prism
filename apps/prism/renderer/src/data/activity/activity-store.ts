import { type DetailsSample, msLeft, withSample } from '#data/activity/details-estimate';
import { type Activity, pinnedFolderHolding } from '@prism/shared';
import { useSyncExternalStore } from 'react';

const MINUTE_MS = 60_000;

/** What the worker last reported it is busy with, and how long reading photos' details has left. */
export interface ReportedActivity {
  activity: Activity;
  detailsLeft: number | null;
}

/** What the library worker last reported; `null` until it reports. */
let latest: ReportedActivity | null = null;
/** How many photos had their details read at each recent report, for working out the rate. */
let samples: DetailsSample[] = [];
const listeners = new Set<() => void>();
let stopListening: (() => void) | undefined;

function receiveActivity(activity: Activity) {
  const { details } = activity;
  if (details) {
    samples = withSample(samples, { ms: Date.now(), read: details.read });
  }
  latest = { activity, detailsLeft: details && msLeft(samples, details.photos - details.read) };
  tellListeners();
}

function tellListeners() {
  for (const listener of listeners) {
    listener();
  }
}

/**
 * Shows `folders` as the pinned folders of a library on a host, as the worker answered a change
 * to them. Its activity says the same up to 250 ms later, and without this the toolbar's pin
 * button would flip back for that moment.
 */
export function showPinnedFolders(folders: string[]) {
  const pinned = latest?.activity.pinned;
  if (latest && pinned) {
    latest = { ...latest, activity: { ...latest.activity, pinned: { ...pinned, folders } } };
    tellListeners();
  }
}

function subscribe(listener: () => void) {
  if (!stopListening) {
    // What came before may be about another folder. The worker's bridge sends it again.
    latest = null;
    samples = [];
    stopListening = globalThis.app.photos.onActivity(receiveActivity);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stopListening?.();
      stopListening = undefined;
    }
  };
}

/**
 * Whether the open folder's share is offline, as its worker last reported. While it is,
 * everything shown comes from the catalog. It changes rarely, so components that read it render
 * again only when it changes, not with every change in the work under way.
 */
export function useShareOffline(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => latest?.activity.offline ?? false,
    () => false,
  );
}

/**
 * Why the open library takes no edits now, as its worker last reported, or `null` if it takes them.
 * Until the worker reports, it is `atOpening`, the reason the library opened with.
 */
export function useReportedReadOnlyReason(atOpening: string | null): string | null {
  return useSyncExternalStore(
    subscribe,
    () => (latest ? latest.activity.readOnlyReason : atOpening),
    () => atOpening,
  );
}

/**
 * What the library worker is busy with, as it last reported, and how long reading photos'
 * details has left at the recent rate. Only the status bar's indicator reads it, so nothing else
 * renders again as it changes. The build prerenders without it.
 */
export function useActivity(): ReportedActivity | null {
  return useSyncExternalStore(
    subscribe,
    () => latest,
    () => null,
  );
}

/** Whether a folder's originals are kept on this Mac: pinned itself, inside a pinned folder, or not. */
export type FolderPin = 'pinned' | 'inside-pinned' | 'not-pinned';

function folderPinOf(folderId: string): FolderPin {
  const holding = pinnedFolderHolding(latest?.activity.pinned?.folders ?? [], folderId);
  if (holding === null) {
    return 'not-pinned';
  }
  return holding === folderId ? 'pinned' : 'inside-pinned';
}

/**
 * Whether the folder `folderId` of a library on a host is pinned, as its worker last reported.
 * It is a plain word, so the toolbar renders again only when it changes, not with every download.
 */
export function useFolderPin(folderId: string): FolderPin {
  return useSyncExternalStore(
    subscribe,
    () => folderPinOf(folderId),
    () => 'not-pinned',
  );
}

/** Calls `listener` once a minute. */
function everyMinute(listener: () => void) {
  const timer = setInterval(listener, MINUTE_MS);
  return () => clearInterval(timer);
}

/**
 * The time now, rounded down to the minute, which moves on once a minute. The worker sends only
 * what changes, so without this "checked 5 min ago" would stay stuck while nothing else changes.
 * The build prerenders at 0.
 */
export function useMinuteClock(): number {
  return useSyncExternalStore(
    everyMinute,
    () => Math.floor(Date.now() / MINUTE_MS) * MINUTE_MS,
    () => 0,
  );
}
