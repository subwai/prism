import type { PrismTrash, TrashCounts, TrashUndoSummary } from '@prism/shared';

/** What the parts of Prism's Trash a host library doesn't offer yet say. */
export const HOST_TRASH_ERROR =
  'Prism’s Trash of a library on a host can’t be opened or undone from this Mac yet.';

/** Why a host library refuses the calls that only a folder library answers. */
export const HOST_REFUSALS = {
  deletes: 'Deleting for good isn’t done through a host.',
  details: 'A host reads its photos’ details itself.',
  original: 'Host library originals are streamed directly from Prism Host.',
  thumbnailStore: 'Host libraries receive thumbnails from Prism Host.',
  trash: HOST_TRASH_ERROR,
};

/** Host-worker implementations of local-only Prism Trash methods. */
export const NO_HOST_PRISM_TRASH = {
  deleteTrashBatch: (_batchId: string): Promise<void> =>
    Promise.reject(new Error(HOST_REFUSALS.deletes)),
  emptyPrismTrash: (): Promise<void> => Promise.reject(new Error(HOST_REFUSALS.deletes)),
  prismTrash: (): Promise<PrismTrash | null> => Promise.resolve(null),
  prismTrashContents: (_batchId: string): Promise<TrashCounts> =>
    Promise.reject(new Error(HOST_REFUSALS.trash)),
  putBackTrashBatch: (_batchId: string): Promise<TrashUndoSummary> =>
    Promise.reject(new Error(HOST_REFUSALS.trash)),
  undoTrash: (_runId: string): Promise<TrashUndoSummary> =>
    Promise.reject(new Error(HOST_REFUSALS.trash)),
};
