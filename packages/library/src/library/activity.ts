import type { Share } from '#disk/share/share';
import type { Indexer } from '#indexer/indexer';
import type { LibraryCopyCheck } from '#library/library-copy-check';
import type { Scheduler } from '#scheduler/scheduler';
import type { Catalog, CatalogActivity } from '@prism/catalog';
import {
  type Activity,
  type FolderCheck,
  type JobCounts,
  type JobKind,
  LIBRARY_COPY_REASON,
  type WalkProgress,
} from '@prism/shared';

/** What `activityOf` builds the library's activity from. */
export interface ActivityParts {
  /** The scheduler's job counts. */
  jobs: Record<JobKind, JobCounts>;
  /** How far the library's walker has got, while it walks. */
  walk: WalkProgress | null;
  /** How the library's last pass over every folder ended. */
  lastCheck: FolderCheck | null;
  /** What the catalog is busy with. */
  catalog: CatalogActivity;
  /** Whether the library's share is offline, which makes the work wait. */
  offline: boolean;
  /** Why the library takes no edits; see `Activity`. */
  readOnlyReason: string | null;
  /** Whether background details and thumbnails ahead of the scroll wait for a launch's check. */
  waitingForLaunchCheck: boolean;
}

/** What the library is busy with, for the status bar. */
export function activityOf({ catalog, ...parts }: ActivityParts): Activity {
  // A folder library sends its edits straight into the files, so it has no outbox, and its
  // originals are at hand, so it pins none.
  return { ...parts, ...catalog, otherHost: null, outbox: null, pinned: null };
}

/**
 * What a library is busy with, from its `scheduler`, its `indexer`'s walker and passes over every
 * folder, its `catalog`, whether its `share` is offline, and its `copyCheck`. `current` works it
 * out now, and `onChange` listeners are called whenever it may have changed.
 */
export function libraryActivity(sources: {
  catalog: Catalog;
  copyCheck: LibraryCopyCheck;
  indexer: Indexer;
  scheduler: Scheduler;
  share: Share;
}) {
  const { catalog, copyCheck, indexer, scheduler, share } = sources;
  const { passes, walker } = indexer;
  return {
    current: () =>
      activityOf({
        catalog: catalog.activity(),
        jobs: scheduler.jobCounts(),
        lastCheck: passes.lastCheck(),
        offline: share.state === 'offline',
        readOnlyReason: copyCheck.isCopy ? LIBRARY_COPY_REASON : null,
        waitingForLaunchCheck: scheduler.isPaused('launch check'),
        walk: walker.progress(),
      }),
    onChange(listener: () => void): () => void {
      const stops = [
        scheduler.onChange(listener),
        walker.onProgress(listener),
        passes.onChange(listener),
        catalog.onActivity(listener),
        share.onChange(listener),
        copyCheck.onChange(listener),
      ];
      return () => stops.map((stop) => stop());
    },
  };
}
