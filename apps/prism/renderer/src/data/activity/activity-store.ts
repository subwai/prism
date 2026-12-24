import { type DetailsSample, msLeft, withSample } from '#data/activity/details-estimate';
import { useFollowedValue, usePartOfFollowedValue } from '#data/use-followed-value';
import { type Activity, FollowedValue, pinnedFolderHolding } from '@prism/shared';

/** What the worker last reported it is busy with, and how long reading photos' details has left. */
export interface ReportedActivity {
  activity: Activity;
  detailsLeft: number | null;
}

/** How many photos had their details read at each recent report, for working out the rate. */
let samples: DetailsSample[] = [];

/** What the library worker last reported; `null` until it reports. */
const reported = new FollowedValue<ReportedActivity | null>(null, ({ initial, show }) => {
  // What came before may be about another folder. The worker's bridge sends it again.
  show(initial);
  samples = [];
  return globalThis.app.photos.onActivity(receiveActivity);
});

function receiveActivity(activity: Activity) {
  const { details } = activity;
  if (details) {
    samples = withSample(samples, { ms: Date.now(), read: details.read });
  }
  reported.show({
    activity,
    detailsLeft: details && msLeft(samples, details.photos - details.read),
  });
}

/**
 * Shows `folders` as the pinned folders of a library on a host, as the worker answered a change
 * to them. Its activity says the same up to 250 ms later, and without this the toolbar's pin
 * button would flip back for that moment.
 */
export function showPinnedFolders(folders: string[]) {
  const latest = reported.current;
  const pinned = latest?.activity.pinned;
  if (latest && pinned) {
    reported.show({
      ...latest,
      activity: { ...latest.activity, pinned: { ...pinned, folders } },
    });
  }
}

/**
 * Whether the open folder's share is offline, as its worker last reported. While it is,
 * everything shown comes from the catalog. It changes rarely, so components that read it render
 * again only when it changes, not with every change in the work under way.
 */
export function useShareOffline(): boolean {
  return usePartOfFollowedValue(reported, (latest) => latest?.activity.offline ?? false);
}

/**
 * Why the open library takes no edits now, as its worker last reported, or `null` if it takes them.
 * Until the worker reports, it is `atOpening`, the reason the library opened with.
 */
export function useReportedReadOnlyReason(atOpening: string | null): string | null {
  return usePartOfFollowedValue(reported, (latest) =>
    latest ? latest.activity.readOnlyReason : atOpening,
  );
}

/**
 * What the library worker is busy with, as it last reported, and how long reading photos'
 * details has left at the recent rate. Only the status bar's indicator reads it, so nothing else
 * renders again as it changes. The build prerenders without it.
 */
export function useActivity(): ReportedActivity | null {
  return useFollowedValue(reported);
}

/** Whether a folder's originals are kept on this Mac: pinned itself, inside a pinned folder, or not. */
export type FolderPin = 'pinned' | 'inside-pinned' | 'not-pinned';

function folderPinOf(latest: ReportedActivity | null, folderId: string): FolderPin {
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
  return usePartOfFollowedValue(reported, (latest) => folderPinOf(latest, folderId));
}
