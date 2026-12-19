import type { PinnedOriginalsAPI } from '@prism/shared';

/**
 * The pinning calls of a folder library's worker. A folder library's originals are at hand on its
 * disk or share, so it pins none.
 */
export const NO_PINNED_ORIGINALS: PinnedOriginalsAPI = {
  setFolderPinned: () =>
    Promise.reject(new Error('Only a library on a Prism Host keeps originals on this Mac.')),
};
