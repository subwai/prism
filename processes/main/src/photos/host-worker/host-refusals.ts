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
