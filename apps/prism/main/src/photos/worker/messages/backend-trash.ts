import { PLAN_CHANGED } from '#photos/plan-changed';
import { requireString } from '#photos/validate';
import type { LibraryViews } from '#photos/worker/views/library-views';
import { trashPlans } from '#photos/worker/views/view-trash-plans';
import { editUnlessCopy, type PhotoLibrary, trashService } from '@prism/library';
import type {
  PrismTrash,
  TrashChoices,
  TrashCounts,
  TrashDestination,
  TrashFileList,
  TrashLocation,
  TrashPlan,
  TrashRunSummary,
  TrashUndoSummary,
  WorkerEvent,
} from '@prism/shared';

export interface BackendTrash {
  deleteTrashBatch: (batchId: string) => Promise<void>;
  emptyPrismTrash: () => Promise<void>;
  getTrashLocation: () => Promise<TrashLocation>;
  prismTrash: () => Promise<PrismTrash | null>;
  prismTrashContents: (batchId: string) => Promise<TrashCounts>;
  putBackTrashBatch: (batchId: string) => Promise<TrashUndoSummary>;
  saveOpenBatches: () => Promise<void>;
  trashView: (
    viewId: string,
    version: number,
    choices: TrashChoices,
    destination: TrashDestination,
  ) => Promise<TrashRunSummary>;
  undoTrash: (runId: string) => Promise<TrashUndoSummary>;
  viewTrashFiles: (
    viewId: string,
    version: number,
    choices: TrashChoices,
  ) => Promise<TrashFileList | null>;
  viewTrashPlan: (
    viewId: string,
    version: number,
    choices: TrashChoices,
  ) => Promise<TrashPlan | null>;
}

/** Wires a worker backend's Trash planning, execution, undo, and Prism Trash management. */
export function createBackendTrash(
  library: PhotoLibrary,
  views: LibraryViews,
  sendEvent: (event: WorkerEvent) => void,
): BackendTrash {
  const plans = trashPlans(library.catalog, views);
  const service = trashService(library, (progress) =>
    sendEvent({ kind: 'trashProgress', progress }),
  );
  return {
    deleteTrashBatch: (batchId) =>
      editUnlessCopy(library.root, () => service.deleteTrashBatch(batchId)),
    emptyPrismTrash: () => editUnlessCopy(library.root, () => service.emptyPrismTrash()),
    getTrashLocation: () => service.getTrashLocation(),
    prismTrash: () => service.prismTrash(),
    prismTrashContents: (batchId) => service.prismTrashContents(batchId),
    putBackTrashBatch: (batchId) =>
      editUnlessCopy(library.root, () => service.putBackTrashBatch(batchId)),
    saveOpenBatches: () => service.saveOpenBatches(),
    trashView: async (viewId, version, choices, destination) => {
      requireString(destination);
      return await editUnlessCopy(library.root, async () => {
        const plan = await plans.plan(viewId, version, choices);
        if (!plan) {
          throw new Error(PLAN_CHANGED);
        }
        return service.trashPlan({ plan, to: destination, view: views.specOf(viewId) });
      });
    },
    undoTrash: (runId) => editUnlessCopy(library.root, () => service.undoTrash(runId)),
    viewTrashFiles: (viewId, version, choices) => plans.files(viewId, version, choices),
    viewTrashPlan: (viewId, version, choices) => plans.plan(viewId, version, choices),
  };
}
