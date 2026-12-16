import {
  batchContents,
  deleteBatchForGood,
  deletePrismTrash,
  dropEmptyBatch,
  listBatches,
  whyNoPrismTrash,
} from '#disk/trash/prism-trash';
import { requireString } from '#library/input-checks';
import type { PhotoLibrary } from '#library/library';
import {
  deleteForGood,
  // `TrashDestination` in `@prism/shared` is only the kind of place the window chose.
  type TrashDestination as RunDestination,
  trashDestinationFor,
} from '#trash/destination';
import { runTrashPlan, type TrashRun } from '#trash/run';
import { findTrashPlace } from '#trash/trash-place';
import { putBackBatch, undoTrashRun } from '#trash/undo';
import type {
  PrismTrash,
  TrashCounts,
  TrashDestination,
  TrashLocation,
  TrashPlan,
  TrashProgress,
  TrashRunSummary,
  TrashUndoSummary,
  ViewSpec,
} from '@prism/shared';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

/** What a plan run needs: the plan, where to send its entries, and optionally the view it came from. */
export interface TrashPlanRequest {
  /** What moving the entries to the Trash will move. */
  plan: TrashPlan;
  /** Where the person chose to send them, checked against where runs go now. */
  to: TrashDestination;
  /** The view the plan came from, remembered in a Prism Trash batch's manifest. */
  view?: Pick<ViewSpec, 'directoryId' | 'filter' | 'search'>;
}

// Runs Undo can still put back; the window offers it only for the last.
const KEPT_RUNS = 8;

/** The name of the share or library folder whose top is `top`, as the window shows it. */
function placeName(top: string) {
  return path.basename(top) || top;
}

/**
 * What a library does with the Trash: runs plans to it, or deletes them for good where there is
 * none, undoes them, and keeps Prism's Trash, inside the library or on its share, whose batches
 * can be put back or deleted for good; see `TrashPlace`. `onProgress` is called as a run goes.
 */
export function trashService(
  library: PhotoLibrary,
  onProgress?: (progress: TrashProgress) => void,
) {
  const runs = new Map<string, TrashRun>();
  /** Where each run under way goes, so its record can be saved as the app quits. */
  const runningTo = new Set<RunDestination>();

  /** Prism's Trash of the library, or `null` if its runs go to the system's Trash. */
  async function findPrismTrash() {
    const place = await findTrashPlace(library);
    return place.kind === 'system' ? null : place;
  }

  /** Where runs go: the system's Trash, Prism's, or, if it can't keep one, nowhere. */
  async function getTrashLocation(): Promise<TrashLocation> {
    const trash = await findPrismTrash();
    if (!trash) {
      return { destination: 'system' };
    }
    const share = placeName(trash.top);
    const blocked = await whyNoPrismTrash(trash);
    return blocked ? { blocked, destination: 'delete', share } : { destination: 'prism', share };
  }

  /** The folder of the batch `batchId` of Prism's Trash, which must be one of its own. */
  async function batchFolder(batchId: string) {
    requireString(batchId);
    const trash = await findPrismTrash();
    if (!trash || batchId !== path.basename(batchId) || batchId.startsWith('.')) {
      throw new Error('That isn’t in Prism’s Trash.');
    }
    return path.join(trash.trash, batchId);
  }

  /**
   * Where a run goes, as the person chose `to`: deleted for good, or the Trash, which may be a
   * new batch of Prism's Trash that remembers `view` if given.
   */
  async function destinationOf(
    to: TrashDestination,
    view?: Pick<ViewSpec, 'directoryId' | 'filter' | 'search'>,
  ) {
    if (to === 'delete') {
      return deleteForGood(library.root);
    }
    return trashDestinationFor(
      library.root,
      await findTrashPlace(library),
      view && {
        filter: view.filter,
        folder: await library.resolve(view.directoryId),
        search: view.search,
      },
    );
  }

  /** Keeps `run` for Undo, with the last few before it, and returns its ID. */
  function keepForUndo(run: TrashRun): string {
    const runId = randomUUID();
    runs.set(runId, run);
    for (const old of [...runs.keys()].slice(0, -KEPT_RUNS)) {
      runs.delete(old);
    }
    return runId;
  }

  /** Forgets the runs into the batches `gone` takes away, which Undo can no longer put back. */
  function forgetRuns(gone: (batch: string) => boolean) {
    for (const [runId, run] of runs) {
      if (run.batch && gone(run.batch)) {
        runs.delete(runId);
      }
    }
  }

  return {
    async deleteTrashBatch(batchId: string): Promise<void> {
      const batch = await batchFolder(batchId);
      forgetRuns((dir) => dir === batch);
      await deleteBatchForGood(batch);
    },

    async emptyPrismTrash(): Promise<void> {
      const trash = await findPrismTrash();
      if (trash) {
        forgetRuns((dir) => path.dirname(dir) === trash.trash);
        await deletePrismTrash(trash.trash);
      }
    },

    getTrashLocation,

    async prismTrash(): Promise<PrismTrash | null> {
      const trash = await findPrismTrash();
      if (!trash) {
        return null;
      }
      return {
        batches: await listBatches(trash.trash),
        share: placeName(trash.top),
      };
    },

    async prismTrashContents(batchId: string): Promise<TrashCounts> {
      return batchContents(await batchFolder(batchId));
    },

    async putBackTrashBatch(batchId: string): Promise<TrashUndoSummary> {
      const batch = await batchFolder(batchId);
      forgetRuns((dir) => dir === batch);
      return putBackBatch(library, batch);
    },

    /**
     * What the run `runId` moved, with where the Trash put each, while Undo still keeps it, or
     * `null` once it doesn't. Prism Host's operation log names the places from it.
     */
    runOf(runId: string): TrashRun | null {
      return runs.get(runId) ?? null;
    },

    /** Saves what each run under way has moved, and from then on each item; see `keepSaved`. */
    async saveOpenBatches(): Promise<void> {
      await Promise.all([...runningTo].map((destination) => destination.keepSaved()));
    },

    async trashPlan({ plan, to, view }: TrashPlanRequest): Promise<TrashRunSummary> {
      requireString(to);
      // Only where the person was told, never deleting for good unasked.
      if ((await getTrashLocation()).destination !== to) {
        throw new Error('Where these go changed since this was planned. Review it again.');
      }
      const destination = await destinationOf(to, view);
      runningTo.add(destination);
      const { error, run, skipped } = await runTrashPlan(library, {
        destination,
        onProgress: (progress) => onProgress?.(progress),
        plan,
      }).finally(() => runningTo.delete(destination));
      if (run.batch && run.trashed.length === 0) {
        await dropEmptyBatch(run.batch).catch(() => null);
      }
      // What was deleted can't come back, so neither does what was moved out of its way.
      const canUndo = to !== 'delete' && (run.trashed.length > 0 || run.moved.length > 0);
      const runId = canUndo ? keepForUndo(run) : null;
      return {
        destination: destination.kind,
        moved: run.moved.length,
        runId,
        skipped,
        trashed: run.trashed.length,
        ...(error === undefined ? {} : { error }),
      };
    },

    undoTrash(runId: string): Promise<TrashUndoSummary> {
      requireString(runId);
      const run = runs.get(runId);
      if (!run) {
        return Promise.reject(new Error('That can no longer be undone.'));
      }
      runs.delete(runId);
      return undoTrashRun(library, run);
    },
  };
}

export type TrashService = ReturnType<typeof trashService>;
